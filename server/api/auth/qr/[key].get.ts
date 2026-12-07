import { CookieJar } from '../../../utils/cookie-jar'
import { fetchUserInfo, qrPoll, qrRefresh } from '../../../utils/chaoxing'
import { enterDgsx } from '../../../utils/dgsx'
import { sessionFromEvent, touchSession } from '../../../utils/session'
import { extractClientIp } from '../../../utils/upstream'
import type { DgsxState } from '../../../../shared/types'

export default defineEventHandler(async (event) => {
  const key = getRouterParam(event, 'key')
  const session = sessionFromEvent(event)
  if (!session?.qr || session.qr.key !== key) {
    return { status: 'error', message: '二维码会话不存在，请重新获取' }
  }
  if (Date.now() - session.qr.createdAt > 3 * 60 * 1000 && session.qr.status === 'waiting') {
    session.qr.status = 'expired'
    touchSession(session)
    return { status: 'expired', message: '二维码已超时，请重新获取' }
  }

  const clientIp = extractClientIp(event) ?? session.clientIp
  if (clientIp) session.clientIp = clientIp
  const jar = new CookieJar(session.cookies, clientIp)
  try {
    const result = await qrPoll(jar, session.qr.uuid, session.qr.enc)

    if (result.status === 'waiting') {
      touchSession(session)
      return { status: 'waiting', message: result.message }
    }
    if (result.status === 'scanned') {
      touchSession(session)
      return { status: 'scanned', message: result.message, nickname: result.nickname, photo: result.photo }
    }
    if (result.status === 'expired') {
      // 自动换一张新二维码，前端无需重建会话
      const refreshed = await qrRefresh(jar)
      session.qr.uuid = refreshed.uuid
      session.qr.enc = refreshed.enc
      session.qr.image = refreshed.image
      session.qr.createdAt = Date.now()
      session.qr.status = 'waiting'
      touchSession(session)
      return { status: 'waiting', message: '二维码已刷新，请用学习通重新扫码', image: refreshed.image }
    }
    if (result.status === 'canceled' || result.status === 'error') {
      session.qr.status = result.status
      touchSession(session)
      return { status: result.status, message: result.message }
    }

    // 确认登录
    const user = await fetchUserInfo(jar)
    session.user = user
    let dgsx: DgsxState
    try {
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
      dgsx = { entered: false, lastError: error instanceof Error ? error.message : String(error) }
    }
    session.dgsx = dgsx
    session.qr.status = 'confirmed'
    touchSession(session)
    return { status: 'confirmed', message: '登录成功', user, dgsx }
  } catch (error) {
    touchSession(session)
    return { status: 'error', message: error instanceof Error ? error.message : String(error) }
  }
})
