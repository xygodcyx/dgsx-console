import type { CoordSystem, MailSettings, RememberedSettings } from '../../shared/types'
import { ensureAccount, patchAutoSign, patchMail, patchSettings } from '../utils/accounts'
import { nextRunAt } from '../utils/auto-sign'
import { isEmail, mailOf, publicMail } from '../utils/mailer'
import { sessionFromEvent } from '../utils/session'

interface Body {
  settings?: Partial<RememberedSettings>
  autoSign?: {
    enabled?: boolean
    paused?: boolean
  }
  mail?: {
    enabled?: boolean
    to?: string
  }
}

const SYSTEMS: CoordSystem[] = ['wgs84', 'gcj02', 'bd09']

export default defineEventHandler(async (event) => {
  const session = sessionFromEvent(event)
  if (!session?.user) return { ok: false, code: 'AUTH', message: '请先登录学习通账号' }

  const body = await readBody<Body>(event).catch(() => null)
  const existing = await ensureAccount(session.user)

  const patch: Partial<RememberedSettings> = {}
  const input = body?.settings ?? {}

  if (typeof input.address === 'string') patch.address = input.address.slice(0, 300)
  if (typeof input.shouldSignAddress === 'string') patch.shouldSignAddress = input.shouldSignAddress.slice(0, 300)
  if (typeof input.remark === 'string') patch.remark = input.remark.slice(0, 300)
  if (typeof input.pcid === 'string') patch.pcid = input.pcid.trim().slice(0, 30)
  if (typeof input.useRandomOffset === 'boolean') patch.useRandomOffset = input.useRandomOffset
  if (input.system && SYSTEMS.includes(input.system)) patch.system = input.system
  if (input.type === 0 || input.type === 1) patch.type = input.type
  if (Number.isFinite(Number(input.lng))) patch.lng = Number(input.lng)
  if (Number.isFinite(Number(input.lat))) patch.lat = Number(input.lat)

  const autoPatch: { enabled?: boolean; paused?: boolean } = {}
  if (typeof body?.autoSign?.enabled === 'boolean') autoPatch.enabled = body.autoSign.enabled
  if (typeof body?.autoSign?.paused === 'boolean') autoPatch.paused = body.autoSign.paused

  // 邮件配置：发件 SMTP 统一由服务端 .env 管理，用户仅可修改开关与接收邮箱
  const mailPatch: Partial<MailSettings> = {}
  const mailInput = body?.mail
  if (mailInput) {
    if (typeof mailInput.enabled === 'boolean') mailPatch.enabled = mailInput.enabled
    if (typeof mailInput.to === 'string') {
      const to = mailInput.to.trim().slice(0, 300)
      if (to && !isEmail(to)) return { ok: false, message: '接收邮箱格式不正确' }
      mailPatch.to = to
    }
  }

  let account = Object.keys(patch).length > 0 ? await patchSettings(session.user, patch) : null
  if (Object.keys(autoPatch).length > 0) account = await patchAutoSign(session.user, autoPatch)
  if (Object.keys(mailPatch).length > 0) account = await patchMail(session.user, mailPatch)
  account = account ?? existing

  return {
    ok: true,
    accountKey: account.key,
    settings: account.settings,
    autoSign: account.autoSign,
    mail: publicMail(mailOf(account)),
    nextRunAt: nextRunAt(account.autoSign, account.key),
  }
})
