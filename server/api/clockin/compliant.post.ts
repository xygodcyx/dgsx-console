import type { CoordSystem } from '../../../shared/types'
import { convertCoord, haversineMeters, parseLngLat } from '../../../shared/geo'
import { CookieJar } from '../../utils/cookie-jar'
import { DgsxLoginError, dgsxBase, fetchClockinFields } from '../../utils/dgsx'
import { reverseAddress } from '../../utils/geo-proxy'
import { sessionFromEvent, touchSession } from '../../utils/session'
import { extractClientIp } from '../../utils/upstream'

interface Body {
  pcid?: string
}

/** 在岗位坐标附近生成一个「合规」签到点：距离在 allowOffset 以内，地址按坐标逆地理 */
export default defineEventHandler(async (event) => {
  const session = sessionFromEvent(event)
  if (!session?.user) return { ok: false, code: 'AUTH', message: '请先登录学习通账号' }
  if (!session.dgsx?.entered) return { ok: false, code: 'DGSX', message: '还没有进入实习系统' }

  const body = await readBody<Body>(event).catch(() => null)
  const pcid = String(body?.pcid ?? '').trim()
  if (!pcid) return { ok: false, message: '缺少 pcid' }

  const clientIp = extractClientIp(event) ?? session.clientIp
  if (clientIp) session.clientIp = clientIp
  const jar = new CookieJar(session.cookies, clientIp)
  const baseUrl = session.dgsx.baseUrl ?? dgsxBase(session.user.fid)

  try {
    const fields = await fetchClockinFields(jar, baseUrl, pcid)
    const work = parseLngLat(fields.workLocation) ?? parseLngLat(fields.location)
    if (!work) return { ok: false, message: '签到页没有岗位坐标，没法生成合规点' }

    const allowOffset = Number(fields.allowOffset || 2000)
    const limit = Math.max(50, Math.min(allowOffset, 2000))
    const radius = 40 + Math.random() * Math.max(10, Math.min(limit * 0.35, 600) - 40)
    const angle = Math.random() * Math.PI * 2
    const latRad = (work[1] * Math.PI) / 180
    const dLat = (radius * Math.cos(angle)) / 111320
    const dLng = (radius * Math.sin(angle)) / (111320 * Math.cos(latRad))
    const bdLng = work[0] + dLng
    const bdLat = work[1] + dLat

    const [wgsLng, wgsLat] = convertCoord(bdLng, bdLat, 'bd09', 'wgs84')
    const reversed = await reverseAddress(wgsLat, wgsLng).catch(() => null)
    const address = reversed || fields.workAddress

    touchSession(session)
    return {
      ok: true,
      lng: Number(wgsLng.toFixed(6)),
      lat: Number(wgsLat.toFixed(6)),
      system: 'wgs84' as CoordSystem,
      address,
      distanceMeters: Math.round(haversineMeters(work[0], work[1], bdLng, bdLat)),
      allowOffset,
      workAddress: fields.workAddress,
    }
  } catch (error) {
    if (error instanceof DgsxLoginError) {
      session.dgsx = { ...session.dgsx, entered: false, lastError: error.message }
      touchSession(session)
      return { ok: false, code: 'DGSX_EXPIRED', message: error.message }
    }
    return { ok: false, code: 'ERROR', message: error instanceof Error ? error.message : String(error) }
  }
})
