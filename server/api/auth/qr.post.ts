import { randomBytes } from 'node:crypto'
import type { CookieRecord } from '../../../shared/types'
import { CookieJar } from '../../utils/cookie-jar'
import { qrStart } from '../../utils/chaoxing'
import { putPendingQr } from '../../utils/qr-store'
import { extractClientIp } from '../../utils/upstream'

export default defineEventHandler(async (event) => {
  const clientIp = extractClientIp(event)
  // 扫码登录过程放在独立的临时池里，不覆盖当前已登录用户的会话（支持多账号添加）
  const freshCookies: CookieRecord[] = []
  const jar = new CookieJar(freshCookies, clientIp)
  try {
    const started = await qrStart(jar)
    const key = randomBytes(8).toString('hex')
    putPendingQr({
      key,
      uuid: started.uuid,
      enc: started.enc,
      image: started.image,
      cookies: freshCookies,
      clientIp,
      createdAt: Date.now(),
      status: 'waiting',
    })
    return { ok: true, key, image: started.image, uuid: started.uuid }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) }
  }
})
