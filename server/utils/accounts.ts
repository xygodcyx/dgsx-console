import { promises as fs } from 'node:fs'
import { dirname, resolve } from 'node:path'
import type {
  AccountRecord,
  AutoSignState,
  ChaoxingUser,
  MailSettings,
  RememberedSettings,
} from '../../shared/types'

const FILE = resolve(process.cwd(), '.data/accounts.json')

const DEFAULT_SETTINGS: RememberedSettings = {
  address: '',
  system: 'wgs84',
  type: 0,
  remark: '',
  shouldSignAddress: '',
  useRandomOffset: true,
}

export const DEFAULT_MAIL: MailSettings = {
  enabled: true,
  provider: 'qq',
  host: 'smtp.qq.com',
  port: 465,
  secure: true,
  user: '',
  pass: '',
  to: '',
  fromName: '签到控制台',
}

const DEFAULT_AUTO: AutoSignState = {
  enabled: true,
  armed: false,
  paused: false,
  windowStart: '08:30',
  windowEnd: '09:00',
}

let cache: Record<string, AccountRecord> | null = null
let saveTimer: NodeJS.Timeout | null = null
let writeChain: Promise<void> = Promise.resolve()

export function accountKey(user: Pick<ChaoxingUser, 'fid' | 'uid'>): string {
  return `${user.fid || '-1'}:${user.uid}`
}

async function load(): Promise<Record<string, AccountRecord>> {
  if (cache) return cache
  try {
    const raw = await fs.readFile(FILE, 'utf8')
    const parsed = JSON.parse(raw) as Record<string, AccountRecord>
    cache = parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    cache = {}
  }
  return cache
}

function persistSoon(): void {
  if (saveTimer) return
  saveTimer = setTimeout(() => {
    saveTimer = null
    const data = cache
    if (!data) return
    writeChain = writeChain
      .then(async () => {
        await fs.mkdir(dirname(FILE), { recursive: true })
        const tmp = `${FILE}.tmp`
        await fs.writeFile(tmp, JSON.stringify(data, null, 2), 'utf8')
        await fs.rename(tmp, FILE)
      })
      .catch((err) => console.error('[accounts] 写入失败', err))
  }, 250)
}

function blank(user: ChaoxingUser): AccountRecord {
  return {
    key: accountKey(user),
    uid: user.uid,
    fid: user.fid,
    uname: user.uname,
    realname: user.realname,
    photoUrl: user.photoUrl,
    settings: { ...DEFAULT_SETTINGS },
    autoSign: { ...DEFAULT_AUTO },
    mail: { ...DEFAULT_MAIL },
    updatedAt: new Date().toISOString(),
  }
}

export async function listAccounts(): Promise<AccountRecord[]> {
  return Object.values(await load())
}

export async function getAccount(user: Pick<ChaoxingUser, 'fid' | 'uid'>): Promise<AccountRecord | null> {
  const all = await load()
  return all[accountKey(user)] ?? null
}

export async function getAccountByKey(key: string): Promise<AccountRecord | null> {
  const all = await load()
  return all[key] ?? null
}

export async function setAccountAlias(key: string, alias: string, fallbackUser?: ChaoxingUser): Promise<AccountRecord | null> {
  const all = await load()
  let record = all[key]
  if (!record && fallbackUser) {
    record = blank(fallbackUser)
    all[key] = record
  }
  if (!record) return null
  const cleaned = alias.trim().replace(/\s+/g, ' ').slice(0, 32)
  record.alias = cleaned || undefined
  record.updatedAt = new Date().toISOString()
  persistSoon()
  return record
}

export async function ensureAccount(user: ChaoxingUser): Promise<AccountRecord> {
  const all = await load()
  const key = accountKey(user)
  const existing = all[key]
  if (existing) {
    existing.uname = user.uname || existing.uname
    existing.realname = user.realname || existing.realname
    existing.photoUrl = user.photoUrl || existing.photoUrl
    existing.updatedAt = new Date().toISOString()
    persistSoon()
    return existing
  }
  const created = blank(user)
  all[key] = created
  persistSoon()
  return created
}

export async function patchSettings(
  user: Pick<ChaoxingUser, 'fid' | 'uid'>,
  patch: Partial<RememberedSettings>,
): Promise<AccountRecord | null> {
  const all = await load()
  const record = all[accountKey(user)]
  if (!record) return null
  record.settings = { ...record.settings, ...patch }
  record.updatedAt = new Date().toISOString()
  persistSoon()
  return record
}

export async function patchMail(
  user: Pick<ChaoxingUser, 'fid' | 'uid'>,
  patch: Partial<MailSettings>,
): Promise<AccountRecord | null> {
  const all = await load()
  const record = all[accountKey(user)]
  if (!record) return null
  record.mail = { ...DEFAULT_MAIL, ...record.mail, ...patch }
  record.updatedAt = new Date().toISOString()
  persistSoon()
  return record
}

export async function patchAutoSign(
  user: Pick<ChaoxingUser, 'fid' | 'uid'>,
  patch: Partial<AutoSignState>,
): Promise<AccountRecord | null> {
  const all = await load()
  const record = all[accountKey(user)]
  if (!record) return null
  record.autoSign = { ...record.autoSign, ...patch }
  record.updatedAt = new Date().toISOString()
  persistSoon()
  return record
}

/** 手动签到成功后「武装」自动签到：第一次手动成功才开始自动跑 */
export async function armAfterManualSuccess(
  user: ChaoxingUser,
  pcid?: string,
): Promise<AccountRecord> {
  const record = await ensureAccount(user)
  record.autoSign.armed = true
  record.autoSign.lastManualAt = new Date().toISOString()
  if (pcid) record.settings.pcid = pcid
  record.updatedAt = new Date().toISOString()
  persistSoon()
  return record
}

export async function markAutoResult(
  user: Pick<ChaoxingUser, 'fid' | 'uid'>,
  patch: Partial<AutoSignState>,
): Promise<void> {
  const all = await load()
  const record = all[accountKey(user)]
  if (!record) return
  record.autoSign = { ...record.autoSign, ...patch }
  record.updatedAt = new Date().toISOString()
  persistSoon()
}
