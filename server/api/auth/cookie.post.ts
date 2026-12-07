import type { DgsxState } from '../../../shared/types'
import { CookieJar, parseImportedCookies } from '../../utils/cookie-jar'
import { fetchUserInfo } from '../../utils/chaoxing'
import { enterDgsx, probeDgsx } from '../../utils/dgsx'
import { ensureSession, touchSession } from '../../utils/session'
import { extractClientIp } from '../../utils/upstream'

interface CookieLoginBody {
  cookie?: string
}

export default defineEventHandler(async (event) => {
  const body = await readBody<CookieLoginBody>(event).catch(() => null)
  const raw = body?.cookie?.trim() ?? ''
  if (!raw) {
    return { ok: false, message: '请粘贴超星 Cookie（支持完整 Cookie 头、Copy as cURL 或 Cookie-Editor JSON）' }
  }

  const parsed = parseImportedCookies(raw)
  if (parsed.cookies.length === 0) {
    return {
      ok: false,
      message: '未解析到有效的超星 Cookie，请粘贴完整 Cookie 请求头、浏览器 F12「复制为 cURL」或 Cookie-Editor 导出的 JSON。',
    }
  }

  const session = ensureSession(event)
  const clientIp = extractClientIp(event) ?? session.clientIp
  if (clientIp) session.clientIp = clientIp

  const freshCookies = parsed.cookies.map((c) => ({ ...c }))
  const jar = new CookieJar(freshCookies, clientIp)

  try {
    const user = await fetchUserInfo(jar)
    session.cookies.splice(0, session.cookies.length, ...freshCookies)
    jar.cookies = session.cookies
    session.user = user
    touchSession(session)

    let dgsx: DgsxState
    try {
      // 若直接粘贴了 *.dgsx.chaoxing.com 的 cURL，先探活当前会话
      if (parsed.sourceHost?.endsWith('.dgsx.chaoxing.com')) {
        const directBase = `https://${parsed.sourceHost}`
        const directProbe = await probeDgsx(jar, directBase)
        if (directProbe.kind === 'ok') {
          dgsx = {
            entered: true,
            enteredAt: Date.now(),
            strategy: 'imported-dgsx-cookie',
            baseUrl: directBase,
            attempts: [{ name: '直连已导入实习会话', ok: true, detail: directProbe.detail }],
          }
          session.dgsx = dgsx
          touchSession(session)
          return { ok: true, user, dgsx, importedCount: parsed.cookies.length, format: parsed.format }
        }
      }

      const entered = await enterDgsx(jar, user.fid)
      dgsx = {
        entered: entered.ok,
        enteredAt: entered.ok ? Date.now() : undefined,
        strategy: entered.strategy,
        baseUrl: entered.baseUrl,
        attempts: entered.attempts,
        lastError: entered.ok ? undefined : entered.message,
      }
    } catch (error) {
      dgsx = {
        entered: false,
        lastError: error instanceof Error ? error.message : String(error),
      }
    }

    session.dgsx = dgsx
    touchSession(session)
    return { ok: true, user, dgsx, importedCount: parsed.cookies.length, format: parsed.format }
  } catch (error) {
    touchSession(session)
    const baseMsg = error instanceof Error ? error.message : String(error)
    if (parsed.missingAuthNames.length > 0) {
      return {
        ok: false,
        message: `${baseMsg}（检测到缺少关键凭证：${parsed.missingAuthNames.join('、')}；请用 F12 → Network 右键 www.chaoxing.com 请求「复制为 cURL」或复制 Request Headers 里的完整 Cookie，避免直接用 document.cookie）`,
      }
    }
    return { ok: false, message: baseMsg }
  }
})
