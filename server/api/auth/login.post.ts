import type { CookieRecord, DgsxState } from '../../../shared/types'
import { ensureAccount } from '../../utils/accounts'
import { CookieJar } from '../../utils/cookie-jar'
import { fetchUserInfo, passportLoginPassword } from '../../utils/chaoxing'
import { enterDgsx } from '../../utils/dgsx'
import { bindAuthenticatedSession } from '../../utils/session'
import { extractClientIp } from '../../utils/upstream'

interface LoginBody {
  uname?: string
  password?: string
}

export default defineEventHandler(async (event) => {
  const body = await readBody<LoginBody>(event).catch(() => null)
  const uname = body?.uname?.trim()
  const password = body?.password ?? ''
  if (!uname || !password) {
    return { ok: false, message: '请输入学习通账号和密码' }
  }

  const clientIp = extractClientIp(event)
  const freshCookies: CookieRecord[] = []
  const jar = new CookieJar(freshCookies, clientIp)

  try {
    const login = await passportLoginPassword(jar, uname, password)
    if (!login.ok) {
      return { ok: false, message: login.message ?? '登录失败' }
    }
    if (login.containTwoFactorLogin) {
      return { ok: false, message: '这个账号开启了双因子登录，请改用 Cookie 导入、浏览器登录或扫码登录。' }
    }

    const user = await fetchUserInfo(jar)
    await ensureAccount(user)

    // 登录成功后顺手打通实习系统，失败不阻塞登录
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
      dgsx = {
        entered: false,
        lastError: error instanceof Error ? error.message : String(error),
      }
    }

    bindAuthenticatedSession(event, {
      cookies: freshCookies,
      user,
      dgsx,
      clientIp,
    })

    return { ok: true, user, dgsx }
  } catch (error) {
    return {
      ok: false,
      message: `登录请求出错：${error instanceof Error ? error.message : String(error)}`,
    }
  }
})
