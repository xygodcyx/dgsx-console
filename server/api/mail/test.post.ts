import { ensureAccount } from '../../utils/accounts'
import { isEmail, mailOf, sendTestMail, smtpConfigured } from '../../utils/mailer'
import { sessionFromEvent } from '../../utils/session'

export default defineEventHandler(async (event) => {
  const session = sessionFromEvent(event)
  if (!session?.user) return { ok: false, code: 'AUTH', message: '请先登录学习通账号' }

  const account = await ensureAccount(session.user)
  const mail = mailOf(account)
  if (!smtpConfigured(mail)) {
    return { ok: false, message: '服务端尚未在 .env 中配置发件邮箱与 SMTP 授权码' }
  }
  if (!mail.to || !isEmail(mail.to)) {
    return { ok: false, message: '请先填写并保存有效的接收邮箱' }
  }
  const result = await sendTestMail(account)
  return { ok: result.sent, message: result.sent ? `测试邮件已发送到 ${mail.to}` : result.error }
})
