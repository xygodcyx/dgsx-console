import { CookieJar } from '../../utils/cookie-jar'
import { DgsxLoginError, dgsxBase, fetchClockinFields } from '../../utils/dgsx'
import { sessionFromEvent, touchSession } from '../../utils/session'
import { extractClientIp } from '../../utils/upstream'
import { parseLngLat } from '../../../shared/geo'

export default defineEventHandler(async (event) => {
  const session = sessionFromEvent(event)
  if (!session?.user) return { ok: false, code: 'AUTH', message: '请先登录学习通账号' }
  if (!session.dgsx?.entered) return { ok: false, code: 'DGSX', message: '还没有进入实习系统' }

  const pcid = String(getQuery(event).pcid ?? '').trim()
  if (!pcid) return { ok: false, message: '缺少 pcid' }

  const clientIp = extractClientIp(event) ?? session.clientIp
  if (clientIp) session.clientIp = clientIp
  const jar = new CookieJar(session.cookies, clientIp)
  const baseUrl = session.dgsx.baseUrl ?? dgsxBase(session.user.fid)

  try {
    const fields = await fetchClockinFields(jar, baseUrl, pcid)
    touchSession(session)
    const workPoint = parseLngLat(fields.workLocation) ?? parseLngLat(fields.location)
    return { ok: true, fields, workPoint }
  } catch (error) {
    if (error instanceof DgsxLoginError) {
      session.dgsx = { ...session.dgsx, entered: false, lastError: error.message }
      touchSession(session)
      return { ok: false, code: 'DGSX_EXPIRED', message: error.message }
    }
    return { ok: false, code: 'ERROR', message: error instanceof Error ? error.message : String(error) }
  }
})
