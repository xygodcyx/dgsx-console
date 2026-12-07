import { attachSessionCookie, findSessionByAccountKey, publicSession, touchSession } from '../../utils/session'

interface SwitchBody {
  key?: string
}

export default defineEventHandler(async (event) => {
  const body = await readBody<SwitchBody>(event).catch(() => null)
  const key = body?.key?.trim()
  if (!key) {
    return { ok: false, message: '缺少要切换的账号标识' }
  }
  const target = findSessionByAccountKey(key)
  if (!target || !target.user) {
    return { ok: false, message: '该账号的服务端会话不存在或已过期，请重新登录' }
  }
  attachSessionCookie(event, target.id)
  touchSession(target)
  return { ok: true, me: publicSession(target) }
})
