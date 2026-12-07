import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import type { Browser, BrowserContext, Cookie as PwCookie, Page } from 'playwright'
import type { CookieRecord, DgsxState, ChaoxingUser, PlaywrightStatus } from '../../shared/types'
import { DESKTOP_UA } from './upstream'

const LOGIN_URL = 'https://passport2.chaoxing.com/login'
const HOME_URL = 'https://i.mooc.chaoxing.com/space/index'
const PLAYWRIGHT_DATA_DIR = resolve(process.cwd(), '.data/playwright')
const SESSION_TTL_MS = 3.5 * 60 * 1000

const QR_SELECTORS = ['#quickCode', '.g_code img', '#qrCode img', 'img[src*="createqr"]', 'img[src*="qrcode"]']
const ERROR_SELECTORS = [
  '.err-tip',
  '.error-tip',
  '.el-message--error .el-message__content',
  '.el-message__content',
  '.el-form-item__error',
]
const CAPTCHA_SELECTORS = [
  '.nc-container',
  '#nc_1_wrapper',
  '.yidun_slider',
  '.yidun_popup',
  '.yidun_panel',
  '.yidun_intelli-tips',
  'iframe[src*="yidun"]',
  '.geetest_panel',
]

const SYSTEM_BROWSER_CANDIDATES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
]

export type PlaywrightLoginMode = 'manual' | 'qr' | 'password'

export interface PlaywrightStorageSnapshot {
  cookies: PwCookie[]
  origins: Array<{ origin: string; localStorage: Array<{ name: string; value: string }> }>
}

export interface PlaywrightPendingSession {
  key: string
  mode: PlaywrightLoginMode
  status: 'waiting' | 'ready' | 'confirmed' | 'expired' | 'canceled' | 'error'
  message: string
  image?: string
  createdAt: number
  clientIp?: string
  browser: Browser
  context: BrowserContext
  page: Page
  cookies?: CookieRecord[]
  storageState?: PlaywrightStorageSnapshot
  finalizing?: Promise<{
    status: 'confirmed' | 'error'
    message: string
    sessionId?: string
    user?: ChaoxingUser
    dgsx?: DgsxState
    storagePath?: string
  }>
  finalResult?: {
    status: 'confirmed' | 'error'
    message: string
    sessionId?: string
    user?: ChaoxingUser
    dgsx?: DgsxState
    storagePath?: string
  }
  closed: boolean
}

const activeSessions = new Map<string, PlaywrightPendingSession>()
let shutdownRegistered = false

function registerShutdownCleanup(): void {
  if (shutdownRegistered) return
  shutdownRegistered = true
  const cleanup = () => {
    for (const session of activeSessions.values()) {
      void closePendingSession(session)
    }
  }
  process.once('SIGTERM', cleanup)
  process.once('SIGINT', cleanup)
}

async function loadPlaywright(): Promise<typeof import('playwright') | null> {
  try {
    return await import('playwright')
  } catch {
    return null
  }
}

export function hasDesktopDisplay(): boolean {
  if (process.platform === 'darwin' || process.platform === 'win32') return true
  return Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY)
}

function resolveExecutablePath(pw: typeof import('playwright')): string | undefined {
  const fromEnv = (process.env.PLAYWRIGHT_EXECUTABLE_PATH ?? '').trim()
  if (fromEnv && existsSync(fromEnv)) return fromEnv

  try {
    const bundled = pw.chromium.executablePath()
    if (bundled && existsSync(bundled)) return bundled
  } catch {
    // 忽略，继续尝试系统浏览器
  }

  for (const candidate of SYSTEM_BROWSER_CANDIDATES) {
    if (existsSync(candidate)) return candidate
  }
  return undefined
}

function resolvePlaywrightProxy(): { server: string; username?: string; password?: string } | undefined {
  const raw = (process.env.UPSTREAM_PROXY || process.env.HTTPS_PROXY || process.env.https_proxy || '').trim()
  if (!raw) return undefined
  try {
    const u = new URL(raw)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return undefined
    return {
      server: `${u.protocol}//${u.host}`,
      ...(u.username ? { username: decodeURIComponent(u.username) } : {}),
      ...(u.password ? { password: decodeURIComponent(u.password) } : {}),
    }
  } catch {
    return undefined
  }
}

export async function getPlaywrightStatus(): Promise<PlaywrightStatus> {
  const pw = await loadPlaywright()
  const display = hasDesktopDisplay()
  if (!pw) {
    return {
      available: false,
      browserInstalled: false,
      hasDisplay: display,
      reason: '未安装 playwright 依赖，请先执行 pnpm install。',
    }
  }
  const executablePath = resolveExecutablePath(pw)
  if (!executablePath) {
    return {
      available: true,
      browserInstalled: false,
      hasDisplay: display,
      reason: '未检测到 Chromium 浏览器内核，请在服务器执行 pnpm playwright:install（或在 .env 配置 PLAYWRIGHT_EXECUTABLE_PATH）。',
    }
  }
  return {
    available: true,
    browserInstalled: true,
    hasDisplay: display,
    executablePath,
  }
}

function isLoginPage(rawUrl: string): boolean {
  try {
    return new URL(rawUrl).hostname.toLowerCase().startsWith('passport2.')
  } catch {
    return true
  }
}

async function detectPassport403(page: Page): Promise<boolean> {
  const url = page.url()
  if (/passport403/i.test(url)) return true
  try {
    const title = await page.title()
    if (/暂时不能访问|403/i.test(title)) return true
  } catch {
    // 忽略
  }
  return false
}

async function readPageError(page: Page): Promise<string> {
  for (const selector of ERROR_SELECTORS) {
    try {
      const loc = page.locator(selector).first()
      if ((await loc.count()) === 0) continue
      if (!(await loc.isVisible())) continue
      const text = ((await loc.textContent({ timeout: 1000 })) ?? '').trim()
      if (text) return text
    } catch {
      // 忽略
    }
  }
  return ''
}

async function detectCaptcha(page: Page): Promise<boolean> {
  for (const selector of CAPTCHA_SELECTORS) {
    try {
      const loc = page.locator(selector).first()
      if ((await loc.count()) === 0) continue
      if (await loc.isVisible()) return true
    } catch {
      // 忽略
    }
  }
  return false
}

function toCookieRecords(pwCookies: PwCookie[]): CookieRecord[] {
  const result: CookieRecord[] = []
  for (const c of pwCookies) {
    const domain = c.domain.replace(/^\./, '').toLowerCase()
    if (domain !== 'chaoxing.com' && !domain.endsWith('.chaoxing.com')) continue
    const expires = c.expires && c.expires > 0 ? Math.round(c.expires * 1000) : null
    result.push({
      name: c.name,
      value: c.value,
      domain,
      path: c.path || '/',
      expires,
      secure: Boolean(c.secure),
      httpOnly: Boolean(c.httpOnly),
    })
  }
  return result
}

/** 把 Playwright 抓到的完整浏览器存储态写到本地 .data/playwright/<fid>_<uid>.json */
export async function savePlaywrightStorageState(
  user: Pick<ChaoxingUser, 'fid' | 'uid'>,
  state: PlaywrightStorageSnapshot,
): Promise<string> {
  await mkdir(PLAYWRIGHT_DATA_DIR, { recursive: true })
  const safeFid = (user.fid || '0').replace(/[^0-9A-Za-z_-]/g, '')
  const safeUid = (user.uid || 'unknown').replace(/[^0-9A-Za-z_-]/g, '')
  const filePath = resolve(PLAYWRIGHT_DATA_DIR, `${safeFid}_${safeUid}.json`)
  await writeFile(filePath, JSON.stringify(state, null, 2), 'utf8')
  return `.data/playwright/${safeFid}_${safeUid}.json`
}

async function launchBrowserContext(headless: boolean): Promise<{
  browser: Browser
  context: BrowserContext
  page: Page
}> {
  const pw = await loadPlaywright()
  if (!pw) {
    throw new Error('未安装 playwright 依赖，请先执行 pnpm install。')
  }
  const executablePath = resolveExecutablePath(pw)
  if (!executablePath) {
    throw new Error('未找到 Chromium 内核，请先运行 pnpm playwright:install 或在 .env 中设置 PLAYWRIGHT_EXECUTABLE_PATH。')
  }

  const proxy = resolvePlaywrightProxy()
  const args = [
    '--disable-blink-features=AutomationControlled',
    ...(process.platform === 'linux' ? ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'] : []),
  ]

  const browser = await pw.chromium.launch({
    headless,
    executablePath,
    args,
    ...(proxy ? { proxy } : {}),
  })
  const context = await browser.newContext({
    userAgent: DESKTOP_UA,
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    viewport: { width: 1280, height: 800 },
  })
  // 隐藏常见 webdriver 特征
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => undefined })
  })
  const page = await context.newPage()
  return { browser, context, page }
}

async function captureQrDataUrl(page: Page): Promise<string> {
  for (const selector of QR_SELECTORS) {
    try {
      const loc = page.locator(selector).first()
      if ((await loc.count()) === 0) continue
      await loc.waitFor({ state: 'visible', timeout: 8000 })
      // 等图片解码完成，避免截到空白
      await page.waitForTimeout(500)
      const buf = await loc.screenshot({ type: 'png' })
      if (buf.length > 100) {
        return `data:image/png;base64,${buf.toString('base64')}`
      }
    } catch {
      // 试下一个选择器
    }
  }
  throw new Error('已在浏览器打开超星登录页，但没有找到二维码图片元素')
}

async function collectAfterLogin(page: Page, context: BrowserContext): Promise<{
  cookies: CookieRecord[]
  storageState: PlaywrightStorageSnapshot
}> {
  // 参考 Harness/chaoxing：回访一次个人空间并等网络静默，确保全部 .chaoxing.com Cookie 落齐
  await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => null)
  if (!page.url().includes('chaoxing.com') || isLoginPage(page.url())) {
    await page.goto(HOME_URL, { waitUntil: 'domcontentloaded', timeout: 25_000 }).catch(() => null)
    await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => null)
  }
  const storageState = (await context.storageState()) as PlaywrightStorageSnapshot
  const cookies = toCookieRecords(storageState.cookies)
  if (cookies.length === 0) {
    throw new Error('浏览器登录完成，但未提取到有效的 chaoxing.com Cookie')
  }
  return { cookies, storageState }
}

export async function closePendingSession(session: PlaywrightPendingSession): Promise<void> {
  if (session.closed) return
  session.closed = true
  await session.browser.close().catch(() => null)
}

async function closeAllInteractiveSessions(): Promise<void> {
  const prev = [...activeSessions.values()]
  activeSessions.clear()
  for (const s of prev) {
    await closePendingSession(s)
  }
}

function startWatchLoop(session: PlaywrightPendingSession): void {
  void (async () => {
    const deadline = session.createdAt + SESSION_TTL_MS
    try {
      while (!session.closed && session.status === 'waiting' && Date.now() < deadline) {
        if (session.page.isClosed()) {
          session.status = 'canceled'
          session.message = '浏览器窗口已关闭，登录已取消'
          await closePendingSession(session)
          return
        }

        if (!isLoginPage(session.page.url())) {
          const collected = await collectAfterLogin(session.page, session.context)
          session.cookies = collected.cookies
          session.storageState = collected.storageState
          session.status = 'ready'
          session.message = '浏览器已完成登录，正在写入本地 Cookie 并进入实习系统…'
          await closePendingSession(session)
          return
        }

        if (await detectPassport403(session.page)) {
          session.status = 'error'
          session.message = '超星登录网关返回 403（当前服务器出口 IP 仍被超星封禁），请改用「Cookie 导入」或配置 UPSTREAM_PROXY。'
          await closePendingSession(session)
          return
        }

        if (session.mode === 'qr') {
          const pageErr = await readPageError(session.page)
          if (/过期|失效|重新获取|刷新/.test(pageErr)) {
            session.status = 'expired'
            session.message = `二维码已失效：${pageErr}`
            await closePendingSession(session)
            return
          }
          try {
            const expiredCount = await session.page.getByText(/二维码[^。]{0,10}(失效|过期)/).count()
            if (expiredCount > 0) {
              session.status = 'expired'
              session.message = '二维码已失效，请重新获取'
              await closePendingSession(session)
              return
            }
          } catch {
            // 忽略
          }
        }

        await session.page.waitForTimeout(1200).catch(() => null)
      }

      if (!session.closed && session.status === 'waiting') {
        session.status = 'expired'
        session.message = '等待浏览器登录超时，请重新发起'
        await closePendingSession(session)
      }
    } catch (error) {
      if (session.status === 'waiting') {
        session.status = 'error'
        session.message = error instanceof Error ? error.message : String(error)
      }
      await closePendingSession(session)
    }
  })()
}

/** 启动 Playwright 交互式登录（弹出浏览器手动登录，或无头浏览器截图扫码） */
export async function startPlaywrightInteractive(params: {
  mode: 'manual' | 'qr'
  clientIp?: string
}): Promise<PlaywrightPendingSession> {
  registerShutdownCleanup()
  // 同一时间只保留一个活跃浏览器实例，避免服务器内存膨胀
  await closeAllInteractiveSessions()

  if (params.mode === 'manual' && !hasDesktopDisplay()) {
    throw new Error('当前服务器没有图形桌面环境（缺少 DISPLAY），无法弹出可见浏览器窗口；请改用「浏览器扫码 / 账密（无头）」或「Cookie 导入」。')
  }

  const envHeadless = (process.env.PLAYWRIGHT_HEADLESS ?? '').trim().toLowerCase()
  const headless = params.mode === 'manual' ? false : envHeadless === 'false' ? false : true
  const { browser, context, page } = await launchBrowserContext(headless)

  try {
    await page.goto(LOGIN_URL, { waitUntil: 'domcontentloaded', timeout: 25_000 })
    if (await detectPassport403(page)) {
      throw new Error('超星登录网关返回 403（当前服务器出口 IP 仍被超星封禁），请改用「Cookie 导入」或配置 UPSTREAM_PROXY。')
    }

    let image: string | undefined
    if (params.mode === 'qr') {
      image = await captureQrDataUrl(page)
    }

    const key = randomBytes(8).toString('hex')
    const session: PlaywrightPendingSession = {
      key,
      mode: params.mode,
      status: 'waiting',
      message:
        params.mode === 'manual'
          ? '已打开真实浏览器窗口，请在弹出的窗口中完成登录（登录成功后会自动回传 Cookie 并关闭窗口）'
          : '已由 Playwright 打开超星登录页并截取二维码，请用学习通 App 扫码确认',
      image,
      createdAt: Date.now(),
      clientIp: params.clientIp,
      browser,
      context,
      page,
      closed: false,
    }
    activeSessions.set(key, session)
    startWatchLoop(session)
    return session
  } catch (error) {
    await browser.close().catch(() => null)
    throw error
  }
}

/** 使用 Playwright 模拟浏览器填写账号密码登录并抓取 Cookie */
export async function loginPasswordViaPlaywright(params: {
  uname: string
  password: string
}): Promise<{ cookies: CookieRecord[]; storageState: PlaywrightStorageSnapshot }> {
  registerShutdownCleanup()
  const envHeadless = (process.env.PLAYWRIGHT_HEADLESS ?? '').trim().toLowerCase()
  const headless = envHeadless === 'false' && hasDesktopDisplay() ? false : true
  const { browser, context, page } = await launchBrowserContext(headless)

  try {
    await page.goto(LOGIN_URL, { waitUntil: 'domcontentloaded', timeout: 25_000 })
    if (await detectPassport403(page)) {
      throw new Error('超星登录网关返回 403（当前服务器出口 IP 仍被超星封禁），请改用「Cookie 导入」或配置 UPSTREAM_PROXY。')
    }

    const phoneInput = page.getByPlaceholder('手机号/超星号').or(page.locator('#phone')).first()
    const pwdInput = page.getByPlaceholder('学习通密码').or(page.locator('#pwd')).first()
    const loginBtn = page.locator('#loginBtn').or(page.getByRole('button', { name: '登录' })).first()

    await phoneInput.waitFor({ state: 'visible', timeout: 10_000 })
    await phoneInput.fill(params.uname)
    await pwdInput.fill(params.password)
    await loginBtn.click()

    const deadline = Date.now() + 30_000
    while (Date.now() < deadline) {
      if (!isLoginPage(page.url())) {
        return await collectAfterLogin(page, context)
      }
      if (await detectPassport403(page)) {
        throw new Error('提交登录后被超星登录网关返回 403，请改用「Cookie 导入」或配置 UPSTREAM_PROXY。')
      }
      if (await detectCaptcha(page)) {
        throw new Error('超星登录触发了滑块/图形验证码，请改用「弹出窗口手动登录」「浏览器扫码」或「Cookie 导入」。')
      }
      const errTip = await readPageError(page)
      if (errTip) {
        throw new Error(`超星登录失败：${errTip}`)
      }
      await page.waitForTimeout(800)
    }

    throw new Error('浏览器登录等待超时，请检查账号密码或是否触发了双因子/验证码校验')
  } finally {
    await browser.close().catch(() => null)
  }
}

export function getPlaywrightSession(key: string | undefined): PlaywrightPendingSession | null {
  if (!key) return null
  return activeSessions.get(key) ?? null
}

export async function cancelPlaywrightSession(key: string | undefined): Promise<boolean> {
  if (!key) return false
  const session = activeSessions.get(key)
  if (!session) return false
  session.status = 'canceled'
  session.message = '已取消浏览器登录'
  activeSessions.delete(key)
  await closePendingSession(session)
  return true
}

export function deletePlaywrightSession(key: string): void {
  activeSessions.delete(key)
}
