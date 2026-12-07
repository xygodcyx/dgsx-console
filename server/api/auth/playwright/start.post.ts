import type { DgsxState } from '../../../../shared/types'
import { ensureAccount } from '../../../utils/accounts'
import { fetchUserInfo } from '../../../utils/chaoxing'
import { CookieJar } from '../../../utils/cookie-jar'
import { enterDgsx } from '../../../utils/dgsx'
import {
  loginPasswordViaPlaywright,
  savePlaywrightStorageState,
  startPlaywrightInteractive,
  type PlaywrightLoginMode,
} from '../../../utils/playwright-auth'
import { bindAuthenticatedSession } from '../../../utils/session'
import { extractClientIp } from '../../../utils/upstream'

interface PlaywrightStartBody {
  mode?: PlaywrightLoginMode
  uname?: string
  password?: string
}

export default defineEventHandler(async (event) => {
  const body = await readBody<PlaywrightStartBody>(event).catch(() => null)
  const mode: PlaywrightLoginMode =
    body?.mode === 'manual' || body?.mode === 'password' || body?.mode === 'qr' ? body.mode : 'qr'
  const clientIp = extractClientIp(event)

  try {
    if (mode === 'password') {
      const uname = body?.uname?.trim() ?? ''
      const password = body?.password ?? ''
      if (!uname || !password) {
        return { ok: false, message: '请输入学习通账号和密码' }
      }

      const collected = await loginPasswordViaPlaywright({ uname, password })
      const jar = new CookieJar(collected.cookies, clientIp)
      const user = await fetchUserInfo(jar)
      await ensureAccount(user)
      const storagePath = await savePlaywrightStorageState(user, collected.storageState).catch(() => undefined)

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
        cookies: collected.cookies,
        user,
        dgsx,
        clientIp,
      })

      return { ok: true, status: 'confirmed', message: '浏览器登录成功，Cookie 已写入本地', user, dgsx, storagePath }
    }

    const session = await startPlaywrightInteractive({ mode, clientIp })
    return {
      ok: true,
      key: session.key,
      mode: session.mode,
      status: session.status,
      message: session.message,
      image: session.image,
    }
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error),
    }
  }
})
