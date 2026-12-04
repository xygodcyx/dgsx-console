import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import nodemailer from 'nodemailer'
import type {
  AccountRecord,
  ClockinFields,
  MailSettings,
} from '../../shared/types'
import { DEFAULT_MAIL } from './accounts'

export const MAIL_PASS_MASK = '••••••••'

let dotEnvLoaded = false

/**
 * 兜底加载项目根目录的 .env 文件（不覆盖已有的 process.env）。
 * 让 `nuxt dev` 与 `node .output/server/index.mjs` 都能直接读取 .env。
 */
function ensureDotEnvLoaded() {
  if (dotEnvLoaded) return
  dotEnvLoaded = true
  const envPath = resolve(process.cwd(), '.env')
  if (!existsSync(envPath)) return
  try {
    const raw = readFileSync(envPath, 'utf8')
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim()
      if (!trimmed || trimmed.startsWith('#')) continue
      const eq = trimmed.indexOf('=')
      if (eq <= 0) continue
      const key = trimmed.slice(0, eq).trim()
      if (!key || process.env[key] !== undefined) continue
      let val = trimmed.slice(eq + 1).trim()
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1)
      }
      process.env[key] = val
    }
  } catch {
    // 忽略 .env 读取异常
  }
}

function parseBool(value: string | undefined, fallback: boolean): boolean {
  if (value == null || value === '') return fallback
  const lower = value.trim().toLowerCase()
  if (['1', 'true', 'yes', 'on'].includes(lower)) return true
  if (['0', 'false', 'no', 'off'].includes(lower)) return false
  return fallback
}

/** 从环境变量（.env）读取服务端统一的 SMTP 发件配置 */
export function envMailConfig(): Omit<MailSettings, 'enabled' | 'to'> {
  ensureDotEnvLoaded()
  const rawProvider = (process.env.MAIL_PROVIDER || 'qq').trim().toLowerCase()
  const provider: 'qq' | 'custom' = rawProvider === 'custom' ? 'custom' : 'qq'
  const host = (process.env.MAIL_HOST || (provider === 'qq' ? 'smtp.qq.com' : '')).trim()
  const parsedPort = Number(process.env.MAIL_PORT)
  const port = Number.isFinite(parsedPort) && parsedPort > 0 && parsedPort <= 65535 ? parsedPort : 465
  const secure = parseBool(process.env.MAIL_SECURE, true)
  const user = (process.env.MAIL_USER || '').trim()
  const pass = (process.env.MAIL_PASS || '').trim()
  const fromName = (process.env.MAIL_FROM_NAME || DEFAULT_MAIL.fromName).trim() || DEFAULT_MAIL.fromName
  return { provider, host, port, secure, user, pass, fromName }
}

/** 合并服务端 .env 发件配置与当前用户的接收邮箱/开关 */
export function mailOf(account: AccountRecord | null): MailSettings {
  const smtp = envMailConfig()
  return {
    ...DEFAULT_MAIL,
    ...smtp,
    enabled: account?.mail?.enabled ?? DEFAULT_MAIL.enabled,
    to: (account?.mail?.to ?? '').trim(),
  }
}

/** 服务端 SMTP 发件配置是否已就绪 */
export function smtpConfigured(mail: MailSettings): boolean {
  const hasHost = mail.provider === 'qq' || Boolean(mail.host?.trim())
  return Boolean(hasHost && mail.user?.trim() && mail.pass?.trim())
}

/** 下发给前端的邮件设置：不包含发件账号与授权码，只返回开关、接收邮箱与服务端发件就绪态 */
export function publicMail(mail: MailSettings) {
  return {
    enabled: mail.enabled,
    to: mail.to,
    smtpConfigured: smtpConfigured(mail),
    passSet: Boolean(mail.pass),
  }
}

export function mailReady(mail: MailSettings): boolean {
  return Boolean(mail.enabled && smtpConfigured(mail) && mail.to && isEmail(mail.to))
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
export function isEmail(value: string): boolean {
  return EMAIL_RE.test(value.trim())
}

function transportOptions(mail: MailSettings) {
  if (mail.provider === 'qq') {
    return { host: 'smtp.qq.com', port: 465, secure: true, auth: { user: mail.user, pass: mail.pass } }
  }
  return {
    host: mail.host,
    port: Number.isFinite(mail.port) ? mail.port : 465,
    secure: Boolean(mail.secure),
    auth: { user: mail.user, pass: mail.pass },
  }
}

export function createMailer(mail: MailSettings) {
  return nodemailer.createTransport({
    ...transportOptions(mail),
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  })
}

export function formatShanghai(at: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(at)
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? ''
  return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}:${get('second')}`
}

export interface SigninMailInfo {
  mode: 'manual' | 'auto'
  account: AccountRecord
  fields: ClockinFields
  address: string
  shouldSignAddress: string
  /** 实际提交的 BD-09 坐标 */
  bd09: [number, number]
  offset: number
  realOffset: number
  allowOffset: number
  type: number
  statusName: string
  ok: boolean
  message: string
  raw?: string
  at?: Date
}

export function buildSigninMail(info: SigninMailInfo): { subject: string; text: string; html: string } {
  const at = formatShanghai(info.at ?? new Date())
  const task = info.fields.pageTitle || `签到任务 ${info.fields.pcid}`
  const title = info.ok ? '✅ 签到成功' : '❌ 签到失败'
  const mode = info.mode === 'auto' ? '自动（08:30–09:00 窗口）' : '手动'
  const kind = info.type === 1 ? '下班' : '上班'
  const subject = `【${info.ok ? '签到成功' : '签到失败'}】${task} · ${at.slice(5, 16)}`

  const lines = [
    `签到结果：${title}`,
    `任务：${task}（pcid ${info.fields.pcid}）`,
    `类型：${kind}（${info.statusName}）`,
    `签到时间：${at}（Asia/Shanghai）`,
    `签到地址：${info.address || '-'}`,
    `签到点名称：${info.shouldSignAddress || '-'}`,
    `提交坐标（BD-09）：${info.bd09[0].toFixed(6)}, ${info.bd09[1].toFixed(6)}`,
    `提交 offset：${info.offset} 米`,
    `实际距岗位：${info.realOffset} 米（允许 ${info.allowOffset} 米）`,
    `触发方式：${mode}`,
    `服务端返回：${info.message || '-'}`,
  ]
  if (info.raw) lines.push(`原始响应：${info.raw.replace(/\s+/g, ' ').slice(0, 300)}`)
  lines.push('', '—— 由签到控制台自动发送')

  const text = lines.join('\n')
  const html = [
    `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'PingFang SC',sans-serif;color:#1f2933;line-height:1.7;max-width:560px">`,
    `<h2 style="margin:0 0 12px;font-size:18px">${title}</h2>`,
    `<table style="border-collapse:collapse;font-size:14px">`,
    ...lines
      .filter((line) => line && !line.startsWith('——'))
      .map((line) => {
        const idx = line.indexOf('：')
        const k = idx > 0 ? line.slice(0, idx) : ''
        const v = idx > 0 ? line.slice(idx + 1) : line
        return `<tr><td style="padding:4px 12px 4px 0;color:#6b7280;white-space:nowrap">${escapeHtml(k)}</td><td style="padding:4px 0">${escapeHtml(v)}</td></tr>`
      }),
    `</table>`,
    `<p style="margin-top:16px;color:#9ca3af;font-size:12px">—— 由签到控制台自动发送</p>`,
    `</div>`,
  ].join('')

  return { subject, text, html }
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

export interface MailSendResult {
  sent: boolean
  skipped?: boolean
  error?: string
}

/** 签到后发邮件；没配置就跳过，失败也不影响签到结果 */
export async function sendSigninMail(info: SigninMailInfo): Promise<MailSendResult> {
  const mail = mailOf(info.account)
  if (!mail.enabled) {
    return { sent: false, skipped: true, error: '邮件通知已关闭' }
  }
  if (!smtpConfigured(mail)) {
    return { sent: false, skipped: true, error: '服务端尚未在 .env 中配置发件 SMTP' }
  }
  if (!mail.to || !isEmail(mail.to)) {
    return { sent: false, skipped: true, error: '未设置有效的接收邮箱' }
  }
  try {
    const { subject, text, html } = buildSigninMail(info)
    const transporter = createMailer(mail)
    await transporter.sendMail({
      from: `"${mail.fromName || '签到控制台'}" <${mail.user}>`,
      to: mail.to,
      subject,
      text,
      html,
    })
    console.log(`[mail] 已发送签到结果到 ${mail.to}（${subject}）`)
    return { sent: true }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.error('[mail] 发送失败', message)
    return { sent: false, error: message }
  }
}

/** 测试邮件：验证服务端 .env SMTP 与用户接收邮箱是否可用 */
export async function sendTestMail(account: AccountRecord): Promise<MailSendResult> {
  const mail = mailOf(account)
  if (!smtpConfigured(mail)) {
    return { sent: false, error: '服务端尚未在 .env 中配置发件邮箱与 SMTP 授权码' }
  }
  if (!mail.to || !isEmail(mail.to)) {
    return { sent: false, error: '请先填写并保存有效的接收邮箱' }
  }
  try {
    const transporter = createMailer(mail)
    await transporter.sendMail({
      from: `"${mail.fromName || '签到控制台'}" <${mail.user}>`,
      to: mail.to,
      subject: '【签到控制台】测试邮件',
      text: `这是一封测试邮件。\n\n如果你收到了它，说明签到结果的邮件通知已经配置好了。\n发送时间：${formatShanghai()}`,
      html: `<p>这是一封测试邮件。</p><p>如果你收到了它，说明签到结果的邮件通知已经配置好了。</p><p>发送时间：${formatShanghai()}</p>`,
    })
    return { sent: true }
  } catch (err) {
    return { sent: false, error: err instanceof Error ? err.message : String(err) }
  }
}
