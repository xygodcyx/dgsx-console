import type { DgsxState } from '../../../shared/types'
import { CookieJar } from '../../utils/cookie-jar'
import { dgsxBase, enterDgsx, probeDgsx, DgsxLoginError } from '../../utils/dgsx'
import { MOBILE_UA, extractClientIp, fetchWithJar } from '../../utils/upstream'
import { ensureSession, touchSession } from '../../utils/session'

interface EnterBody {
  entryUrl?: string
}

export default defineEventHandler(async (event) => {
  const session = ensureSession(event)
  if (!session.user) {
    return { ok: false, message: '请先登录学习通账号' }
  }
  const body = await readBody<EnterBody>(event).catch(() => null)
  const clientIp = extractClientIp(event) ?? session.clientIp
  if (clientIp) session.clientIp = clientIp
  const jar = new CookieJar(session.cookies, clientIp)

  try {
    if (body?.entryUrl) {
      const url = body.entryUrl.trim()
      if (!/^https:\/\/[\w.-]+\.chaoxing\.com\//.test(url)) {
        return { ok: false, message: '入口链接需要是 *.chaoxing.com 的网址' }
      }
      const res = await fetchWithJar(jar, url, { ua: MOBILE_UA, kind: 'document', referer: 'https://v1.chaoxing.com/' })
      const base = new URL(res.url).origin
      const probe = await probeDgsx(jar, base)
      const dgsx: DgsxState = {
        entered: probe.kind === 'ok',
        enteredAt: probe.kind === 'ok' ? Date.now() : undefined,
        strategy: 'manual-entry-url',
        baseUrl: base,
        cxid: extractCxid(probe.html),
        attempts: [{ name: '手动入口链接', ok: probe.kind === 'ok', detail: probe.detail }],
        lastError: probe.kind === 'ok' ? undefined : probe.detail,
      }
      session.dgsx = dgsx
      touchSession(session)
      return { ok: dgsx.entered, dgsx, message: probe.detail }
    }

    const entered = await enterDgsx(jar, session.user.fid)
    const dgsx: DgsxState = {
      entered: entered.ok,
      enteredAt: entered.ok ? Date.now() : undefined,
      strategy: entered.strategy,
      baseUrl: entered.baseUrl,
      attempts: entered.attempts,
      lastError: entered.ok ? undefined : entered.message,
    }
    session.dgsx = dgsx
    touchSession(session)
    return { ok: entered.ok, dgsx, message: entered.message }
  } catch (error) {
    const message = error instanceof DgsxLoginError ? error.message : error instanceof Error ? error.message : String(error)
    session.dgsx = { ...(session.dgsx ?? { entered: false }), entered: false, baseUrl: dgsxBase(session.user.fid), lastError: message }
    touchSession(session)
    return { ok: false, message, dgsx: session.dgsx }
  }
})

function extractCxid(html: string): string | undefined {
  const match = html.match(/id="cxid"\s+value="(\d+)"/) ?? html.match(/cxid=(\d+)/)
  return match?.[1]
}
