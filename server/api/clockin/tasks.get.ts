import { CookieJar } from '../../utils/cookie-jar'
import { DgsxLoginError, dgsxBase, fetchClockinMenus } from '../../utils/dgsx'
import { sessionFromEvent, touchSession } from '../../utils/session'
import { extractClientIp } from '../../utils/upstream'

export default defineEventHandler(async (event) => {
  const session = sessionFromEvent(event)
  if (!session?.user) {
    return { ok: false, code: 'AUTH', message: '请先登录学习通账号' }
  }
  if (!session.dgsx?.entered) {
    return { ok: false, code: 'DGSX', message: session.dgsx?.lastError ?? '还没有进入实习系统', dgsx: session.dgsx }
  }

  const clientIp = extractClientIp(event) ?? session.clientIp
  if (clientIp) session.clientIp = clientIp
  const jar = new CookieJar(session.cookies, clientIp)
  const baseUrl = session.dgsx.baseUrl ?? dgsxBase(session.user.fid)

  try {
    const menus = await fetchClockinMenus(jar, baseUrl)
    touchSession(session)
    return { ok: true, menus, dgsx: session.dgsx }
  } catch (error) {
    if (error instanceof DgsxLoginError) {
      session.dgsx = { ...session.dgsx, entered: false, lastError: error.message }
      touchSession(session)
      return { ok: false, code: 'DGSX_EXPIRED', message: error.message, dgsx: session.dgsx }
    }
    return { ok: false, code: 'ERROR', message: error instanceof Error ? error.message : String(error) }
  }
})
