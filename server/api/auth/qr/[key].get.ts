import type { DgsxState } from '../../../../shared/types'
import { ensureAccount } from '../../../utils/accounts'
import { CookieJar } from '../../../utils/cookie-jar'
import { fetchUserInfo, qrPoll, qrRefresh } from '../../../utils/chaoxing'
import { enterDgsx } from '../../../utils/dgsx'
import { deletePendingQr, getPendingQr } from '../../../utils/qr-store'
import { bindAuthenticatedSession } from '../../../utils/session'
import { extractClientIp } from '../../../utils/upstream'

export default defineEventHandler(async (event) => {
  const key = getRouterParam(event, 'key')
  const pending = getPendingQr(key)
  if (!pending) {
    return { status: 'error', message: '二维码会话不存在，请重新获取' }
  }
  if (Date.now() - pending.createdAt > 3 * 60 * 1000 && pending.status === 'waiting') {
    pending.status = 'expired'
    return { status: 'expired', message: '二维码已超时，请重新获取' }
  }

  const clientIp = extractClientIp(event) ?? pending.clientIp
  if (clientIp) pending.clientIp = clientIp
  const jar = new CookieJar(pending.cookies, clientIp)
  try {
    const result = await qrPoll(jar, pending.uuid, pending.enc)

    if (result.status === 'waiting') {
      return { status: 'waiting', message: result.message }
    }
    if (result.status === 'scanned') {
      return { status: 'scanned', message: result.message, nickname: result.nickname, photo: result.photo }
    }
    if (result.status === 'expired') {
      // 自动换一张新二维码，前端无需重建会话
      const refreshed = await qrRefresh(jar)
      pending.uuid = refreshed.uuid
      pending.enc = refreshed.enc
      pending.image = refreshed.image
      pending.createdAt = Date.now()
      pending.status = 'waiting'
      return { status: 'waiting', message: '二维码已刷新，请用学习通重新扫码', image: refreshed.image }
    }
    if (result.status === 'canceled' || result.status === 'error') {
      pending.status = result.status
      return { status: result.status, message: result.message }
    }

    // 确认登录
    const user = await fetchUserInfo(jar)
    await ensureAccount(user)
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

    bindAuthenticatedSession(event, {
      cookies: pending.cookies,
      user,
      dgsx,
      clientIp,
    })
    deletePendingQr(pending.key)
    return { status: 'confirmed', message: '登录成功', user, dgsx }
  } catch (error) {
    return { status: 'error', message: error instanceof Error ? error.message : String(error) }
  }
})
