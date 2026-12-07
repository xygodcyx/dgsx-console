import type { CookieRecord } from '../../shared/types'

/**
 * 在缺少 headers.getSetCookie() 的环境中，安全拆分逗号拼接的多条 Set-Cookie，
 * 避免误切 Expires=Wed, 04 Dec 2026 ... 中的逗号。
 */
function splitSetCookieHeader(header: string): string[] {
  return header
    .split(/,(?=\s*[!#$%&'*+\-.^_`|~0-9A-Za-z]+=)/)
    .map((s) => s.trim())
    .filter(Boolean)
}

function parseSetCookie(raw: string, requestHost: string, clockOffsetMs: number): CookieRecord | null {
  const parts = raw.split(';')
  const pair = parts.shift()
  if (!pair) return null
  const eq = pair.indexOf('=')
  if (eq < 0) return null
  const name = pair.slice(0, eq).trim()
  const value = pair.slice(eq + 1).trim()
  if (!name) return null

  let domain = requestHost.toLowerCase()
  let path = '/'
  let expires: number | null = null
  let maxAge: number | null = null
  let secure = false
  let httpOnly = false

  for (const part of parts) {
    const trimmed = part.trim()
    if (!trimmed) continue
    const i = trimmed.indexOf('=')
    const key = (i < 0 ? trimmed : trimmed.slice(0, i)).trim().toLowerCase()
    const val = i < 0 ? '' : trimmed.slice(i + 1).trim()
    switch (key) {
      case 'domain': {
        const cleaned = val.replace(/^\./, '').toLowerCase()
        if (cleaned) domain = cleaned
        break
      }
      case 'path': {
        if (val) path = val
        break
      }
      case 'expires': {
        const t = Date.parse(val)
        if (!Number.isNaN(t)) expires = t + clockOffsetMs
        break
      }
      case 'max-age': {
        const n = parseInt(val, 10)
        if (!Number.isNaN(n)) maxAge = n
        break
      }
      case 'secure':
        secure = true
        break
      case 'httponly':
        httpOnly = true
        break
      default:
        break
    }
  }

  if (maxAge !== null) expires = Date.now() + maxAge * 1000
  if (expires !== null && expires <= Date.now()) {
    // 过期即删除
    return { name, value: '', domain, path, expires: 0, secure, httpOnly }
  }
  return { name, value, domain, path, expires, secure, httpOnly }
}

function domainMatches(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`)
}

function pathMatches(reqPath: string, cookiePath: string): boolean {
  if (cookiePath === '/' || reqPath === cookiePath) return true
  if (!reqPath.startsWith(cookiePath)) return false
  return cookiePath.endsWith('/') || reqPath[cookiePath.length] === '/'
}

/**
 * 极简 CookieJar：按域/路径匹配，直接引用传入的数组（保证会话对象同步）。
 */
export class CookieJar {
  cookies: CookieRecord[]
  /** 可选：关联浏览器公网 IPv4，供 upstream 透传请求来源 */
  clientIp?: string

  constructor(cookies: CookieRecord[] = [], clientIp?: string) {
    this.cookies = cookies
    this.clientIp = clientIp
  }

  absorb(headers: Headers, url: string): void {
    const host = new URL(url).hostname.toLowerCase()
    const dateHeader = headers.get('date')
    const serverDateMs = dateHeader ? Date.parse(dateHeader) : Number.NaN
    // 用上游响应的 Date 校准服务器时钟偏差，避免本地时钟超前导致短生命周期 Cookie 被误删
    const clockOffsetMs = Number.isNaN(serverDateMs) ? 0 : Date.now() - serverDateMs

    const setCookies = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : []
    const fallback = headers.get('set-cookie')
    const raws = setCookies.length > 0 ? setCookies : fallback ? splitSetCookieHeader(fallback) : []
    for (const raw of raws) {
      const record = parseSetCookie(raw, host, clockOffsetMs)
      if (!record) continue
      const same = this.cookies.find(
        (c) => c.name === record.name && c.domain === record.domain && c.path === record.path,
      )
      if (record.expires === 0) {
        if (same) this.cookies.splice(this.cookies.indexOf(same), 1)
        continue
      }
      if (same) {
        same.value = record.value
        same.expires = record.expires
        same.secure = record.secure
        same.httpOnly = record.httpOnly
      } else {
        this.cookies.push(record)
      }
    }
  }

  headerFor(url: string): string {
    const parsed = new URL(url)
    const host = parsed.hostname.toLowerCase()
    const path = parsed.pathname || '/'
    const now = Date.now()
    const matched = this.cookies.filter((c) => {
      if (c.expires !== null && c.expires <= now) return false
      if (!domainMatches(host, c.domain)) return false
      if (c.secure && parsed.protocol !== 'https:') return false
      if (!pathMatches(path, c.path)) return false
      return true
    })
    // 长路径优先，保证 cookie 覆盖顺序
    matched.sort((a, b) => b.path.length - a.path.length)
    return matched.map((c) => `${c.name}=${c.value}`).join('; ')
  }

  has(domain: string): boolean {
    return this.cookies.some((c) => domainMatches(domain, c.domain) && c.expires !== 0)
  }
}
