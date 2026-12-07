import * as cheerio from 'cheerio'
import type { ChaoxingUser } from '../../shared/types'
import { encryptByAES } from './crypto'
import { DESKTOP_UA, fetchWithJar, formBody } from './upstream'
import type { CookieJar } from './cookie-jar'

const PASSPORT = 'https://passport2.chaoxing.com'
const WWW = 'https://www.chaoxing.com'

export interface PasswordLoginResult {
  ok: boolean
  message?: string
  url?: string
  containTwoFactorLogin?: boolean
  twoFactorLoginPCUrl?: string
}

export async function passportLoginPassword(
  jar: CookieJar,
  uname: string,
  password: string,
): Promise<PasswordLoginResult> {
  const body = formBody({
    fid: '-1',
    uname: encryptByAES(uname),
    password: encryptByAES(password),
    // 页面里 refer 已经是编码过的字符串，jQuery 提交时又编码了一次
    refer: encodeURIComponent(`${WWW}/`),
    t: 'true',
    forbidotherlogin: '0',
    validate: '',
    doubleFactorLogin: '0',
    independentId: '0',
    independentNameId: '0',
  })

  const res = await fetchWithJar(jar, `${PASSPORT}/fanyalogin`, {
    method: 'POST',
    ua: DESKTOP_UA,
    referer: `${PASSPORT}/login?fid=&newversion=true&refer=${encodeURIComponent(`${WWW}/`)}`,
    headers: {
      'content-type': 'application/x-www-form-urlencoded; charset=UTF-8',
      'x-requested-with': 'XMLHttpRequest',
      accept: 'application/json, text/javascript, */*; q=0.01',
    },
    body,
  })

  let data: Record<string, unknown> | null = null
  try {
    data = JSON.parse(res.text) as Record<string, unknown>
  } catch {
    data = null
  }

  if (!data) {
    return { ok: false, message: `登录接口返回了非 JSON 内容：${res.text.slice(0, 160)}` }
  }

  if (data.status === true || data.status === 'true') {
    return {
      ok: true,
      url: typeof data.url === 'string' ? decodeURIComponent(data.url) : undefined,
      containTwoFactorLogin: Boolean(data.containTwoFactorLogin),
      twoFactorLoginPCUrl: typeof data.twoFactorLoginPCUrl === 'string' ? data.twoFactorLoginPCUrl : undefined,
    }
  }

  if (data.weakpwd) {
    return { ok: false, message: '账号需要先修改弱密码后才能登录，请先在浏览器里完成一次登录。' }
  }

  const message =
    (typeof data.msg2 === 'string' && data.msg2) ||
    (typeof data.msg === 'string' && data.msg) ||
    (typeof data.mes === 'string' && data.mes) ||
    '账号或密码错误'
  return { ok: false, message }
}

export async function fetchUserInfo(jar: CookieJar): Promise<ChaoxingUser> {
  const res = await fetchWithJar(jar, `${WWW}/engine2/header/user-info`, {
    ua: DESKTOP_UA,
    headers: { accept: 'application/json, text/javascript, */*; q=0.01', 'x-requested-with': 'XMLHttpRequest' },
  })
  let data: { code?: number; data?: Record<string, unknown> } | null = null
  try {
    data = JSON.parse(res.text)
  } catch {
    data = null
  }
  if (!data || data.code !== 1 || !data.data) {
    throw new Error('登录状态校验失败：无法读取用户信息')
  }
  const raw = data.data
  return {
    uid: String(raw.uid ?? ''),
    uname: String(raw.uname ?? ''),
    fid: String(raw.fid ?? ''),
    realname: String(raw.realname ?? ''),
    photoUrl: String(raw.photoUrl ?? ''),
    fids: Array.isArray(raw.fids) ? raw.fids.map(String) : [],
  }
}

function parseHidden(html: string, id: string): string {
  const $ = cheerio.load(html)
  return ($(`#${id}`).attr('value') ?? '').trim()
}

export interface QrStartResult {
  uuid: string
  enc: string
  image: string
}

const LOGIN_REFERER = `${PASSPORT}/login?fid=&newversion=true`

export async function qrStart(jar: CookieJar): Promise<QrStartResult> {
  // 优先直接走官方 /refreshQRCode 接口：直接签发 uuid/enc 与 JSESSIONID/route，
  // 避免访问带 refer 的 /login HTML 页面在服务器环境触发 302 重定向循环。
  let primaryError: Error | null = null
  try {
    return await qrRefresh(jar)
  } catch (err) {
    primaryError = err instanceof Error ? err : new Error(String(err))
  }

  // 兜底：请求不带 refer 的精简登录页提取隐藏字段 uuid / enc
  try {
    const page = await fetchWithJar(jar, LOGIN_REFERER, { ua: DESKTOP_UA })
    if (page.status !== 200) {
      throw new Error(`二维码登录页返回 ${page.status}`)
    }
    const uuid = parseHidden(page.text, 'uuid')
    const enc = parseHidden(page.text, 'enc')
    if (!uuid || !enc) {
      throw new Error('二维码登录页里没找到 uuid / enc，可能需要验证码或接口已变更。')
    }
    const image = await fetchQrImage(jar, uuid)
    return { uuid, enc, image }
  } catch (fallbackErr) {
    const fallbackMsg = fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr)
    throw new Error(`${primaryError.message}；兜底登录页也失败：${fallbackMsg}`)
  }
}

export async function fetchQrImage(jar: CookieJar, uuid: string): Promise<string> {
  const res = await fetchWithJar(jar, `${PASSPORT}/createqr?uuid=${encodeURIComponent(uuid)}&fid=-1`, {
    ua: DESKTOP_UA,
    referer: LOGIN_REFERER,
    headers: { accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8' },
  })
  const type = res.headers.get('content-type') ?? 'image/jpeg'
  if (!type.startsWith('image/')) {
    throw new Error(`二维码图片接口返回了 ${type}：${res.text.slice(0, 120)}`)
  }
  return `data:${type.split(';')[0]};base64,${res.buffer.toString('base64')}`
}

export interface QrRefreshResult {
  uuid: string
  enc: string
  image: string
}

/** 申请/刷新二维码（对应页面的 refreshQRCode） */
export async function qrRefresh(jar: CookieJar): Promise<QrRefreshResult> {
  const res = await fetchWithJar(jar, `${PASSPORT}/refreshQRCode`, {
    method: 'POST',
    ua: DESKTOP_UA,
    referer: LOGIN_REFERER,
    headers: {
      origin: PASSPORT,
      'x-requested-with': 'XMLHttpRequest',
      accept: 'application/json, text/javascript, */*; q=0.01',
    },
  })
  let data: { uuid?: string; enc?: string } | null = null
  try {
    data = JSON.parse(res.text)
  } catch {
    data = null
  }
  if (!data?.uuid || !data.enc) {
    throw new Error(`二维码申请接口返回异常（HTTP ${res.status}）`)
  }
  const image = await fetchQrImage(jar, data.uuid)
  return { uuid: data.uuid, enc: data.enc, image }
}

export interface QrPollResult {
  status: 'waiting' | 'scanned' | 'confirmed' | 'expired' | 'canceled' | 'error'
  message: string
  nickname?: string
  photo?: string
}

export async function qrPoll(jar: CookieJar, uuid: string, enc: string): Promise<QrPollResult> {
  const res = await fetchWithJar(jar, `${PASSPORT}/getauthstatus/v2`, {
    method: 'POST',
    ua: DESKTOP_UA,
    referer: LOGIN_REFERER,
    headers: {
      origin: PASSPORT,
      'content-type': 'application/x-www-form-urlencoded; charset=UTF-8',
      'x-requested-with': 'XMLHttpRequest',
      accept: 'application/json, text/javascript, */*; q=0.01',
    },
    body: formBody({ enc, uuid, doubleFactorLogin: '0', forbidotherlogin: '0' }),
  })

  let data: Record<string, unknown> | null = null
  try {
    data = JSON.parse(res.text)
  } catch {
    data = null
  }
  if (!data) return { status: 'error', message: `扫码状态接口返回异常：${res.text.slice(0, 120)}` }

  if (data.status === true || data.status === 'true') {
    return { status: 'confirmed', message: '已确认登录' }
  }

  const type = String(data.type ?? '')
  const mes = typeof data.mes === 'string' ? data.mes : ''
  if (type === '4') {
    const uid = String(data.uid ?? '')
    return {
      status: 'scanned',
      message: `已扫码：${String(data.nickname ?? '')}，请在手机上确认`,
      nickname: typeof data.nickname === 'string' ? data.nickname : undefined,
      photo: uid ? `https://photo.chaoxing.com/p/${uid}_160` : undefined,
    }
  }
  if (type === '2') return { status: 'expired', message: '二维码已失效' }
  if (type === '6') return { status: 'canceled', message: '已在手机上取消登录' }
  if (type === '7') return { status: 'error', message: mes || '登录出错' }
  return { status: 'waiting', message: mes || '等待扫码' }
}
