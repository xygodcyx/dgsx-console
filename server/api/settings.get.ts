import { ensureAccount } from '../utils/accounts'
import { nextRunAt } from '../utils/auto-sign'
import { mailOf, publicMail } from '../utils/mailer'
import { sessionFromEvent } from '../utils/session'

export default defineEventHandler(async (event) => {
  const session = sessionFromEvent(event)
  if (!session?.user) return { ok: false, code: 'AUTH', message: '请先登录学习通账号' }

  const account = await ensureAccount(session.user)
  return {
    ok: true,
    accountKey: account.key,
    settings: account.settings,
    autoSign: account.autoSign,
    mail: publicMail(mailOf(account)),
    nextRunAt: nextRunAt(account.autoSign, account.key),
    serverTime: new Date().toISOString(),
  }
})
