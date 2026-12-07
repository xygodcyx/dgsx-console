import type { CookieRecord, DgsxState } from '../../../shared/types'
import { CookieJar } from '../../utils/cookie-jar'
import { fetchUserInfo, passportLoginPassword } from '../../utils/chaoxing'
import { enterDgsx } from '../../utils/dgsx'
import { ensureSession, touchSession } from '../../utils/session'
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

  const session = ensureSession(event)
  const clientIp = extractClientIp(event) ?? session.clientIp
  if (clientIp) session.clientIp = clientIp
  const freshCookies: CookieRecord[] = []
  const jar = new CookieJar(freshCookies, clientIp)

  try {
    const login = await passportLoginPassword(jar, uname, password)
    if (!login.ok) {
      touchSession(session)
      return { ok: false, message: login.message ?? '登录失败' }
    }
    session.cookies.splice(0, session.cookies.length, ...freshCookies)
    // 后续 fetchUserInfo / enterDgsx 写入的新 Cookie 直接同步回 session.cookies
    jar.cookies = session.cookies
    touchSession(session)
    if (login.containTwoFactorLogin) {
      return { ok: false, message: '这个账号开启了双因子登录，请改用二维码扫码登录。' }
    }

    const user = await fetchUserInfo(jar)
    session.user = user
    touchSession(session)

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
    session.dgsx = dgsx
    touchSession(session)

    return { ok: true, user, dgsx }
  } catch (error) {
    return {
      ok: false,
      message: `登录请求出错：${error instanceof Error ? error.message : String(error)}`,
    }
  }
})
