import type { CookieRecord } from '../../shared/types'

function parseSetCookie(raw: string, requestHost: string): CookieRecord | null {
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
    const i = trimmed.indexOf('=')
    const key = (i < 0 ? trimmed : trimmed.slice(0, i)).toLowerCase()
    const val = i < 0 ? '' : trimmed.slice(i + 1)
    switch (key) {
      case 'domain':
        domain = val.replace(/^\./, '').toLowerCase()
        break
      case 'path':
        path = val || '/'
        break
      case 'expires': {
        const t = Date.parse(val)
        if (!Number.isNaN(t)) expires = t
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

/**
 * 极简 CookieJar：按域/路径匹配，直接引用传入的数组（保证会话对象同步）。
 */
export class CookieJar {
  cookies: CookieRecord[]

  constructor(cookies: CookieRecord[] = []) {
    this.cookies = cookies
  }

  absorb(headers: Headers, url: string): void {
    const host = new URL(url).hostname.toLowerCase()
    const setCookies = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : []
    const fallback = headers.get('set-cookie')
    const raws = setCookies.length > 0 ? setCookies : fallback ? [fallback] : []
    for (const raw of raws) {
      const record = parseSetCookie(raw, host)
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
      if (!path.startsWith(c.path)) return false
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
