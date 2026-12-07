import * as cheerio from 'cheerio'
import type { ClockinFields, ClockinMenu, EnterAttempt } from '../../shared/types'
import { MOBILE_UA, fetchWithJar, formBody } from './upstream'
import type { CookieJar } from './cookie-jar'

const HOME_HOST = 'https://v1.chaoxing.com'

export class DgsxLoginError extends Error {
  code = 'DGSX_LOGIN_EXPIRED' as const
  constructor(message = '实习系统登录态已失效，请重新进入') {
    super(message)
  }
}

export function dgsxBase(fid: string): string {
  // 仅用于离线 mock 验证：把 dgsx 主机指向本地假服务
  const override = process.env.DGSX_BASE_OVERRIDE
  if (override) return override.replace(/\/+$/, '')
  return `https://v${fid || '1'}.dgsx.chaoxing.com`
}

function isLoginWall(html: string): boolean {
  return html.includes('用户登录状态异常') || html.includes('请重新登录')
}

function isNoPlan(html: string): boolean {
  return html.includes('您目前没有实习计划')
}

export interface HomeApp {
  mAppId: string
  appId: string
  name: string
}

/** 读取「学习通 → 应用中心」的首页，解析所有可启动的应用卡片 */
export async function fetchHomeApps(jar: CookieJar, fid: string): Promise<{ ok: boolean; apps: HomeApp[]; detail: string }> {
  const res = await fetchWithJar(jar, `${HOME_HOST}/mobile/homePage?fid=${fid}`, {
    ua: MOBILE_UA,
    kind: 'document',
    referer: 'https://www.chaoxing.com/',
  })
  if (res.status !== 200) {
    return { ok: false, apps: [], detail: `homePage HTTP ${res.status}` }
  }
  const $ = cheerio.load(res.text)
  const apps: HomeApp[] = []
  $('[onclick^="openApp("]').each((_, el) => {
    const onclick = $(el).attr('onclick') ?? ''
    const match = onclick.match(/openApp\(\s*(\d+)\s*,\s*(\d+)/)
    if (!match) return
    const [, mAppId, appId] = match
    if (!mAppId || !appId) return
    const name = ($(el).find('.item-text, .name, span, p').first().text() || $(el).text() || '').trim()
    if (apps.some((a) => a.appId === appId && a.mAppId === mAppId)) return
    apps.push({ mAppId, appId, name })
  })
  if (apps.length === 0) {
    if (isLoginWall(res.text)) return { ok: false, apps: [], detail: '学习通首页要求登录（Cookie 未生效）' }
    return { ok: false, apps: [], detail: '首页没有解析到应用卡片，页面结构可能变了' }
  }
  return { ok: true, apps, detail: `发现 ${apps.length} 个应用` }
}

interface TallyInfo {
  status?: boolean
  deptId?: string
  roleId?: string
  fid?: string
  time?: string
  enc?: string
  uname?: string
}

async function postJson<T>(jar: CookieJar, url: string, body: Record<string, string>, referer?: string): Promise<T | null> {
  const res = await fetchWithJar(jar, url, {
    method: 'POST',
    ua: MOBILE_UA,
    kind: 'xhr',
    origin: new URL(url).origin,
    referer,
    headers: {
      'content-type': 'application/x-www-form-urlencoded; charset=UTF-8',
    },
    body: formBody(body),
  })
  try {
    return JSON.parse(res.text) as T
  } catch {
    return null
  }
}

async function getJson<T>(jar: CookieJar, url: string, referer?: string): Promise<T | null> {
  const res = await fetchWithJar(jar, url, {
    ua: MOBILE_UA,
    kind: 'xhr',
    referer,
  })
  try {
    return JSON.parse(res.text) as T
  } catch {
    return null
  }
}

/** 应用中心「实习」入口：getTallyInfo → getAppInfo → 打开 uc.chaoxing.com 授权链 */
export async function launchHomeApp(
  jar: CookieJar,
  app: HomeApp,
  fid: string,
): Promise<{ ok: boolean; detail: string; finalUrl?: string; host?: string }> {
  const homeReferer = `${HOME_HOST}/mobile/homePage?fid=${fid}`
  const tally = await postJson<TallyInfo>(
    jar,
    `${HOME_HOST}/mobile/getTallyInfo`,
    {
      id: app.appId,
      mAppId: app.mAppId,
    },
    homeReferer,
  )
  if (!tally?.status) {
    return { ok: false, detail: `getTallyInfo 未返回有效票据（${app.name || app.appId}）` }
  }

  const query = new URLSearchParams({
    id: app.appId,
    mAppId: app.mAppId,
    roleId: tally.roleId ?? '',
    deptId: tally.deptId ?? '',
    fid: tally.fid ?? fid,
    time: tally.time ?? '',
    enc: tally.enc ?? '',
  })
  const info = await getJson<{ status?: boolean; url?: string; info?: { openAddr?: string; name?: string } }>(
    jar,
    `${HOME_HOST}/mobileSet/getAppInfo?${query.toString()}`,
    homeReferer,
  )
  if (!info?.status) {
    return { ok: false, detail: `getAppInfo 拒绝了请求（${app.name || app.appId}）` }
  }

  const launchUrl = info.url || info.info?.openAddr
  if (!launchUrl) {
    return { ok: false, detail: 'getAppInfo 没有返回可用的启动地址' }
  }

  const res = await fetchWithJar(jar, launchUrl, { ua: MOBILE_UA, kind: 'document', referer: homeReferer })
  const finalUrl = res.url
  return {
    ok: true,
    detail: `已打开「${info.info?.name || app.name || app.appId}」→ ${finalUrl.slice(0, 160)}`,
    finalUrl,
    host: new URL(finalUrl).origin,
  }
}

export interface ProbeResult {
  kind: 'ok' | 'login' | 'noPlan' | 'other'
  html: string
  url: string
  detail: string
}

/** 探测某台 dgsx 主机上是否已有有效会话 */
export async function probeDgsx(jar: CookieJar, baseUrl: string): Promise<ProbeResult> {
  const res = await fetchWithJar(jar, `${baseUrl}/dgsx/mobile/myapply`, {
    ua: MOBILE_UA,
    kind: 'document',
    referer: `${baseUrl}/`,
  })
  const html = res.text
  if (res.status !== 200) return { kind: 'other', html, url: res.url, detail: `HTTP ${res.status}` }
  if (isLoginWall(html)) return { kind: 'login', html, url: res.url, detail: '要求登录' }
  if (isNoPlan(html)) return { kind: 'noPlan', html, url: res.url, detail: '当前账号没有实习计划' }
  if (html.includes('znavIcons') || html.includes('clockin')) {
    return { kind: 'ok', html, url: res.url, detail: '已进入实习系统' }
  }
  return { kind: 'other', html, url: res.url, detail: '未知页面' }
}

export interface EnterResult {
  ok: boolean
  strategy: string
  baseUrl: string
  attempts: EnterAttempt[]
  message: string
}

/** 从 passport 登录态一路进入 dgsx：应用中心 → 授权 → dgsx 设会话 */
export async function enterDgsx(jar: CookieJar, fid: string): Promise<EnterResult> {
  const attempts: EnterAttempt[] = []
  const home = await fetchHomeApps(jar, fid)
  attempts.push({ name: '应用中心首页', ok: home.ok, detail: home.detail })

  if (!home.ok) {
    const base = dgsxBase(fid)
    const probe = await probeDgsx(jar, base)
    attempts.push({ name: '直连实习系统', ok: probe.kind === 'ok', detail: probe.detail })
    return {
      ok: probe.kind === 'ok',
      strategy: probe.kind === 'ok' ? 'existing-session' : 'failed',
      baseUrl: base,
      attempts,
      message: probe.kind === 'ok' ? '已有实习系统会话' : home.detail,
    }
  }

  const candidates = home.apps.filter((app) => /实习|签到|岗位/.test(app.name))
  const pool = candidates.length > 0 ? candidates : home.apps

  for (const app of pool) {
    try {
      const launched = await launchHomeApp(jar, app, fid)
      attempts.push({ name: `启动「${app.name || app.appId}」`, ok: launched.ok, detail: launched.detail })
      if (!launched.ok) continue
      const base = launched.host ?? dgsxBase(fid)
      const probe = await probeDgsx(jar, base)
      attempts.push({ name: '实习系统会话', ok: probe.kind === 'ok', detail: probe.detail })
      if (probe.kind === 'ok') {
        return {
          ok: true,
          strategy: `app:${app.name || app.appId}`,
          baseUrl: base,
          attempts,
          message: '已进入实习系统',
        }
      }
    } catch (error) {
      attempts.push({
        name: `启动「${app.name || app.appId}」`,
        ok: false,
        detail: error instanceof Error ? error.message : String(error),
      })
    }
  }

  return { ok: false, strategy: 'failed', baseUrl: dgsxBase(fid), attempts, message: '没能进入实习系统' }
}

/** 解析 myapply 页面上的所有功能菜单 */
export function parseMenus(html: string): ClockinMenu[] {
  const $ = cheerio.load(html)
  const menus: ClockinMenu[] = []
  const seen = new Set<string>()
  $('[onclick*="OpenUrl"]').each((_, el) => {
    const onclick = $(el).attr('onclick') ?? ''
    const match = onclick.match(/OpenUrl\(\s*'([^']+)'\s*,\s*'([^']*)'\s*\)/)
    if (!match) return
    const [, url, title] = match
    if (!url || !url.includes('/mobile/clockin/show')) return
    if (seen.has(url)) return
    seen.add(url)
    const pcid = /pcid=(\d+)/.exec(url)?.[1] ?? ''
    menus.push({ pcid, title: title || '签到', url })
  })
  return menus
}

export async function fetchClockinMenus(jar: CookieJar, baseUrl: string): Promise<ClockinMenu[]> {
  const res = await fetchWithJar(jar, `${baseUrl}/dgsx/mobile/myapply`, {
    ua: MOBILE_UA,
    kind: 'document',
    referer: `${baseUrl}/`,
  })
  if (isLoginWall(res.text)) throw new DgsxLoginError()
  return parseMenus(res.text)
}

export function parseClockinFields(html: string, pcid: string): ClockinFields {
  const $ = cheerio.load(html)
  const inputs: Record<string, string> = {}
  $('input').each((_, el) => {
    const id = $(el).attr('id')
    const name = $(el).attr('name')
    const key = id || name
    if (!key) return
    inputs[key] = ($(el).attr('value') ?? '').trim()
  })

  const should = $('.should_bntover').first()
  const redAddressName = $('.redAddressName').first().text().trim()

  return {
    pcid,
    pageTitle: $('title').text().trim(),
    inputs,
    clockinId: inputs.clockinId ?? '',
    recruitId: inputs.recruitId ?? '',
    pcmajorid: inputs.pcmajorid ?? '',
    fid: inputs.fid ?? '',
    cxid: inputs.cxid ?? '',
    location: inputs.location ?? '',
    workLocation: inputs.workLocation ?? '',
    workAddress: inputs.workAddress ?? '',
    redAddressName,
    isOnTimeSign: inputs.isOnTimeSign ?? '0',
    isZzsx: inputs.isZzsx ?? '0',
    allowOffset: inputs.allowOffset ?? '2000',
    anywheresign: inputs.anywheresign ?? '0',
    statusName: inputs.statusName ?? '上班',
    workStart: should.attr('workStart') ?? should.attr('workstart') ?? '',
    workEnd: should.attr('workEnd') ?? should.attr('workend') ?? '',
    offduty: inputs.offduty ?? '0',
    codecolor: inputs.codecolor ?? '',
    havestar: inputs.havestar ?? '',
    worktype: inputs.worktype ?? '',
    loginExpired: false,
  }
}

export async function fetchClockinFields(jar: CookieJar, baseUrl: string, pcid: string): Promise<ClockinFields> {
  const res = await fetchWithJar(jar, `${baseUrl}/mobile/clockin/show?pcid=${encodeURIComponent(pcid)}`, {
    ua: MOBILE_UA,
    kind: 'document',
    referer: `${baseUrl}/dgsx/mobile/myapply`,
  })
  if (isLoginWall(res.text)) throw new DgsxLoginError()
  return parseClockinFields(res.text, pcid)
}

export interface SubmitFields {
  pcid: string
  address: string
  /** 最终提交用的 BD-09 坐标 */
  lng: string
  lat: string
  type: number
  statusName: string
  remark?: string
  offset: number
  /** shouldSignAddress 字段，默认取签到页的岗位地址，可在前端改写 */
  shouldSignAddress?: string
}

export interface SubmitResponse {
  ok: boolean
  message: string
  raw: string
}

export function buildClockinForm(
  fields: ClockinFields,
  payload: SubmitFields,
): { path: string; fields: Record<string, string> } {
  const path = fields.isOnTimeSign === '1' ? '/mobile/clockin/addclockin2' : '/mobile/clockin/addclockin'
  return {
    path,
    fields: {
      id: fields.clockinId,
      type: String(payload.type),
      recruitId: fields.recruitId,
      pcid: fields.pcid,
      pcmajorid: fields.pcmajorid,
      address: payload.address,
      geolocation: `${payload.lng},${payload.lat}`,
      remark: payload.remark ?? '',
      workStart: fields.workStart,
      workEnd: fields.workEnd,
      images: '',
      allowOffset: fields.allowOffset,
      offset: String(payload.offset),
      offduty: fields.offduty || '0',
      codecolor: fields.codecolor,
      havestar: fields.havestar,
      worktype: fields.worktype,
      changeLocation: fields.location,
      statusName: payload.statusName,
      shouldSignAddress: (payload.shouldSignAddress ?? '').trim() || fields.redAddressName || fields.workAddress,
    },
  }
}

export async function submitClockin(
  jar: CookieJar,
  baseUrl: string,
  fields: ClockinFields,
  payload: SubmitFields,
): Promise<SubmitResponse> {
  const built = buildClockinForm(fields, payload)
  const body = formBody(built.fields)
  const url = built.path

  const res = await fetchWithJar(jar, `${baseUrl}${url}`, {
    method: 'POST',
    ua: MOBILE_UA,
    kind: 'xhr',
    origin: baseUrl,
    referer: `${baseUrl}/mobile/clockin/show?pcid=${payload.pcid}`,
    headers: {
      'content-type': 'application/x-www-form-urlencoded; charset=UTF-8',
    },
    body,
  })

  if (isLoginWall(res.text)) throw new DgsxLoginError()

  let data: { success?: boolean; msg?: string; info?: unknown } | null = null
  try {
    data = JSON.parse(res.text)
  } catch {
    data = null
  }
  if (!data) {
    return { ok: false, message: `服务端返回了非 JSON：${res.text.slice(0, 200)}`, raw: res.text }
  }
  return {
    ok: Boolean(data.success),
    message: data.success ? '打卡成功' : String(data.msg ?? '打卡失败'),
    raw: res.text,
  }
}
