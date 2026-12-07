import type { DgsxState } from '../../../../shared/types'
import { ensureAccount } from '../../../utils/accounts'
import { fetchUserInfo } from '../../../utils/chaoxing'
import { CookieJar } from '../../../utils/cookie-jar'
import { enterDgsx } from '../../../utils/dgsx'
import {
  deletePlaywrightSession,
  getPlaywrightSession,
  savePlaywrightStorageState,
} from '../../../utils/playwright-auth'
import { attachSessionCookie, bindAuthenticatedSession } from '../../../utils/session'
import { extractClientIp } from '../../../utils/upstream'

export default defineEventHandler(async (event) => {
  const key = getRouterParam(event, 'key')
  const session = getPlaywrightSession(key)
  if (!session) {
    return { status: 'error', message: '浏览器登录会话不存在或已结束，请重新发起' }
  }

  if (session.status === 'waiting') {
    return { status: 'waiting', message: session.message, image: session.image }
  }

  if (session.status === 'expired' || session.status === 'canceled' || session.status === 'error') {
    const out = { status: session.status, message: session.message }
    deletePlaywrightSession(session.key)
    return out
  }

  if (session.finalResult) {
    if (session.finalResult.sessionId) attachSessionCookie(event, session.finalResult.sessionId)
    return session.finalResult
  }

  // status === 'ready'：完成校验、写入本地存储态、打通实习系统并绑定多账号会话
  if (!session.finalizing) {
    session.finalizing = (async () => {
      try {
        const clientIp = extractClientIp(event) ?? session.clientIp
        const cookies = (session.cookies ?? []).map((c) => ({ ...c }))
        const jar = new CookieJar(cookies, clientIp)
        const user = await fetchUserInfo(jar)
        await ensureAccount(user)
        const storagePath = session.storageState
          ? await savePlaywrightStorageState(user, session.storageState).catch(() => undefined)
          : undefined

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

        const bound = bindAuthenticatedSession(event, {
          cookies,
          user,
          dgsx,
          clientIp,
        })

        session.status = 'confirmed'
        session.finalResult = {
          status: 'confirmed',
          message: '浏览器登录成功，Cookie 已写入本地',
          sessionId: bound.id,
          user,
          dgsx,
          storagePath,
        }
        deletePlaywrightSession(session.key)
        return session.finalResult
      } catch (error) {
        session.status = 'error'
        session.finalResult = {
          status: 'error',
          message: error instanceof Error ? error.message : String(error),
        }
        deletePlaywrightSession(session.key)
        return session.finalResult
      }
    })()
  }

  const out = await session.finalizing
  if (out.sessionId) attachSessionCookie(event, out.sessionId)
  return out
})
