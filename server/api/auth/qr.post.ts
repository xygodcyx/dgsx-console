import { randomBytes } from 'node:crypto'
import type { CookieRecord } from '../../../shared/types'
import { CookieJar } from '../../utils/cookie-jar'
import { qrStart } from '../../utils/chaoxing'
import { ensureSession, touchSession } from '../../utils/session'
import { extractClientIp } from '../../utils/upstream'

export default defineEventHandler(async (event) => {
  const session = ensureSession(event)
  const clientIp = extractClientIp(event) ?? session.clientIp
  if (clientIp) session.clientIp = clientIp
  // 发起新一轮扫码登录时使用干净的 CookieJar，避免残留的 Chaoxing Cookie 触发登录页重定向循环
  const freshCookies: CookieRecord[] = []
  const jar = new CookieJar(freshCookies, clientIp)
  try {
    const started = await qrStart(jar)
    session.cookies.splice(0, session.cookies.length, ...freshCookies)
    session.qr = {
      key: randomBytes(8).toString('hex'),
      uuid: started.uuid,
      enc: started.enc,
      image: started.image,
      createdAt: Date.now(),
      status: 'waiting',
    }
    touchSession(session)
    return { ok: true, key: session.qr.key, image: session.qr.image, uuid: started.uuid }
  } catch (error) {
    touchSession(session)
    return { ok: false, message: error instanceof Error ? error.message : String(error) }
  }
})
