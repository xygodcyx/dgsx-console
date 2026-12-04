import { randomBytes } from 'node:crypto'
import { CookieJar } from '../../utils/cookie-jar'
import { qrStart } from '../../utils/chaoxing'
import { ensureSession, touchSession } from '../../utils/session'

export default defineEventHandler(async (event) => {
  const session = ensureSession(event)
  const jar = new CookieJar(session.cookies)
  try {
    const started = await qrStart(jar)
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
