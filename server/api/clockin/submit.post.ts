import type { CoordSystem, SubmitPayloadRecord } from '../../../shared/types'
import { convertCoord, haversineMeters, parseLngLat } from '../../../shared/geo'
import { armAfterManualSuccess, ensureAccount } from '../../utils/accounts'
import { CookieJar } from '../../utils/cookie-jar'
import { DgsxLoginError, buildClockinForm, dgsxBase, fetchClockinFields, submitClockin } from '../../utils/dgsx'
import { sessionFromEvent, touchSession } from '../../utils/session'
import { extractClientIp } from '../../utils/upstream'
import { sendSigninMail } from '../../utils/mailer'

interface SubmitBody {
  pcid?: string
  address?: string
  lng?: number | string
  lat?: number | string
  system?: CoordSystem
  type?: number
  statusName?: string
  remark?: string
  shouldSignAddress?: string
  /** 前端指定的 offset（米）；不传则用实际距离 */
  offset?: number
  dryRun?: boolean
}

const SYSTEMS: CoordSystem[] = ['wgs84', 'gcj02', 'bd09']

export default defineEventHandler(async (event) => {
  const session = sessionFromEvent(event)
  if (!session?.user) return { ok: false, code: 'AUTH', message: '请先登录学习通账号' }
  if (!session.dgsx?.entered) return { ok: false, code: 'DGSX', message: '还没有进入实习系统' }

  const body = await readBody<SubmitBody>(event).catch(() => null)
  const pcid = String(body?.pcid ?? '').trim()
  const lng = Number(body?.lng)
  const lat = Number(body?.lat)
  const system: CoordSystem = SYSTEMS.includes(body?.system as CoordSystem) ? (body?.system as CoordSystem) : 'bd09'
  const type = body?.type === 1 ? 1 : 0
  const statusName = body?.statusName?.trim() || (type === 1 ? '下班' : '上班')
  const address = body?.address?.trim() ?? ''
  const shouldSignAddress = body?.shouldSignAddress?.trim() ?? ''

  if (!pcid) return { ok: false, message: '缺少 pcid' }
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return { ok: false, message: '经纬度不合法' }
  if (lng < -180 || lng > 180 || lat < -90 || lat > 90) return { ok: false, message: '经纬度超出范围' }
  if (!address) return { ok: false, message: '请填写签到地址' }

  const clientIp = extractClientIp(event) ?? session.clientIp
  if (clientIp) session.clientIp = clientIp
  const jar = new CookieJar(session.cookies, clientIp)
  const baseUrl = session.dgsx.baseUrl ?? dgsxBase(session.user.fid)

  try {
    const fields = await fetchClockinFields(jar, baseUrl, pcid)
    const work = parseLngLat(fields.workLocation) ?? parseLngLat(fields.location)
    const [bdLng, bdLat] = convertCoord(lng, lat, system, 'bd09')
    const realOffset = work ? Math.round(haversineMeters(work[0], work[1], bdLng, bdLat)) : 0
    const override = Number(body?.offset)
    const hasOverride = Number.isFinite(override) && override >= 0
    const offset = hasOverride ? Math.round(override) : realOffset

    const built = buildClockinForm(fields, {
      pcid: fields.pcid,
      address,
      lng: bdLng.toFixed(6),
      lat: bdLat.toFixed(6),
      type,
      statusName,
      remark: body?.remark ?? '',
      offset,
      shouldSignAddress,
    })
    const payload: SubmitPayloadRecord = {
      url: `${baseUrl}${built.path}`,
      fields: built.fields,
      offset,
      geolocation: built.fields.geolocation ?? '',
      isOnTimeSign: fields.isOnTimeSign === '1',
    }

    const allowOffset = Number(fields.allowOffset || 2000)
    const warning =
      realOffset > allowOffset && fields.anywheresign === '0'
        ? hasOverride
          ? `实际坐标距岗位 ${realOffset} 米，超过允许误差 ${allowOffset} 米；已按你指定的 offset=${offset} 提交，但服务端若自行校验坐标仍可能拒绝。`
          : `当前坐标距岗位地址 ${realOffset} 米，超过允许误差 ${allowOffset} 米，服务端可能会拒绝。`
        : undefined

    if (body?.dryRun === true) {
      return {
        ok: true,
        dryRun: true,
        payload,
        warning,
        workPoint: work,
        submittedFrom: { system, lng, lat },
        bd09: [bdLng, bdLat],
      }
    }

    const result = await submitClockin(jar, baseUrl, fields, {
      pcid: fields.pcid,
      address,
      lng: bdLng.toFixed(6),
      lat: bdLat.toFixed(6),
      type,
      statusName,
      remark: body?.remark ?? '',
      offset,
      shouldSignAddress,
    })
    if (result.ok) {
      // 手动成功一次 → 自动签到的「武装」条件满足
      await armAfterManualSuccess(session.user, pcid)
    }
    touchSession(session)

    // 发结果邮件（失败不影响签到本身）
    const account = await ensureAccount(session.user)
    const mail = await sendSigninMail({
      mode: 'manual',
      account,
      fields,
      address,
      shouldSignAddress: built.fields.shouldSignAddress ?? '',
      bd09: [bdLng, bdLat],
      offset,
      realOffset,
      allowOffset,
      type,
      statusName,
      ok: result.ok,
      message: result.message || '',
      raw: result.raw.slice(0, 500),
    })

    return {
      ok: result.ok,
      message: result.message,
      raw: result.raw.slice(0, 800),
      mail,
      payload,
      warning,
      workPoint: work,
      bd09: [bdLng, bdLat],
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
