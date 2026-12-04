import { clearSessionCookie } from '../../utils/session'

/**
 * 「退出」= 切换账号：只清浏览器 cookie，服务端会话保留，
 * 这样自动签到还能用该账号的登录态继续跑；彻底清除请删 .data/sessions.json。
 */
export default defineEventHandler((event) => {
  clearSessionCookie(event)
  return { ok: true }
})
