export type CoordSystem = 'wgs84' | 'gcj02' | 'bd09'

export interface ChaoxingUser {
  uid: string
  uname: string
  fid: string
  realname: string
  photoUrl: string
  fids: string[]
}

export interface CookieRecord {
  name: string
  value: string
  domain: string
  path: string
  expires: number | null
  secure: boolean
  httpOnly: boolean
}

export interface EnterAttempt {
  name: string
  ok: boolean
  detail: string
}

export interface DgsxState {
  entered: boolean
  enteredAt?: number
  strategy?: string
  baseUrl?: string
  cxid?: string
  lastError?: string
  attempts?: EnterAttempt[]
}

export type QrStatus = 'waiting' | 'scanned' | 'confirmed' | 'expired' | 'canceled' | 'error'

export interface QrState {
  key: string
  uuid: string
  enc: string
  image: string
  createdAt: number
  status: QrStatus
  message?: string
  nickname?: string
  photo?: string
}

export interface SessionRecord {
  id: string
  createdAt: number
  updatedAt: number
  cookies: CookieRecord[]
  /** 首次登录/访问时的浏览器公网 IPv4，用于透传给上游请求 */
  clientIp?: string
  user?: ChaoxingUser
  dgsx?: DgsxState
  qr?: QrState
}

export interface ClockinMenu {
  pcid: string
  title: string
  url: string
}

export interface ClockinFields {
  pcid: string
  pageTitle: string
  inputs: Record<string, string>
  clockinId: string
  recruitId: string
  pcmajorid: string
  fid: string
  cxid: string
  location: string
  workLocation: string
  workAddress: string
  redAddressName: string
  isOnTimeSign: string
  isZzsx: string
  allowOffset: string
  anywheresign: string
  statusName: string
  workStart: string
  workEnd: string
  offduty: string
  codecolor: string
  havestar: string
  worktype: string
  loginExpired: boolean
}

export interface SubmitPayloadRecord {
  url: string
  fields: Record<string, string>
  offset: number
  geolocation: string
  isOnTimeSign: boolean
}

export interface GeoPlace {
  displayName: string
  lat: number
  lon: number
  type?: string
}

export interface MeResponse {
  authenticated: boolean
  user?: ChaoxingUser
  dgsx?: DgsxState
}

export interface LoginResult {
  ok: boolean
  message?: string
  user?: ChaoxingUser
}

export interface SubmitResult {
  ok: boolean
  message: string
  raw?: string
  payload?: SubmitPayloadRecord
}

/** 记住的签到编辑状态（按用户隔离） */
export interface RememberedSettings {
  pcid?: string
  address: string
  lng?: number
  lat?: number
  system: CoordSystem
  type: number
  remark: string
  shouldSignAddress: string
  useRandomOffset: boolean
}

export interface AutoSignState {
  enabled: boolean
  armed: boolean
  paused: boolean
  windowStart: string
  windowEnd: string
  lastManualAt?: string
  lastRunAt?: string
  lastRunDate?: string
  lastResult?: 'success' | 'error' | 'skipped'
  lastMessage?: string
}

/** 邮件通知设置（默认 QQ 邮箱 SMTP） */
export interface MailSettings {
  enabled: boolean
  provider: 'qq' | 'custom'
  host: string
  port: number
  secure: boolean
  /** 发件邮箱（QQ 邮箱地址） */
  user: string
  /** SMTP 授权码，仅存服务端，不下发 */
  pass: string
  /** 接收签到结果的邮箱，可随时改 */
  to: string
  fromName: string
}

export interface AccountRecord {
  key: string
  uid: string
  fid: string
  uname: string
  realname?: string
  /** 用户自定义备注名（优先于 realname / uname 展示） */
  alias?: string
  photoUrl?: string
  settings: RememberedSettings
  autoSign: AutoSignState
  mail: MailSettings
  updatedAt: string
}

export interface SavedAccountSummary {
  key: string
  sessionId: string
  uid: string
  fid: string
  uname: string
  realname?: string
  alias?: string
  photoUrl?: string
  dgsxEntered: boolean
  autoSignEnabled: boolean
  autoSignArmed: boolean
  autoSignPaused: boolean
  updatedAt: number
  isCurrent: boolean
}

export interface PlaywrightStatus {
  available: boolean
  browserInstalled: boolean
  hasDisplay: boolean
  executablePath?: string
  reason?: string
}
