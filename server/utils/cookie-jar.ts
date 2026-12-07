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

export interface ParsedCookieImport {
  cookies: CookieRecord[]
  sourceHost?: string
  format: 'json' | 'netscape' | 'devtools-table' | 'curl' | 'header'
  missingAuthNames: string[]
}

const HOST_SCOPED_COOKIE_NAMES = new Set(['jsessionid', 'jrose', 'route', 'ingresscookie', 'serverid'])

function isChaoxingDomain(domain: string): boolean {
  const clean = domain.replace(/^\./, '').toLowerCase()
  return clean === 'chaoxing.com' || clean.endsWith('.chaoxing.com')
}

function isHostScopedCookie(name: string): boolean {
  const lower = name.toLowerCase()
  return HOST_SCOPED_COOKIE_NAMES.has(lower) || lower.startsWith('bigipserver')
}

function normalizeExpiry(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
    // 浏览器扩展通常导出秒级时间戳，JS Date 用毫秒
    return val < 1e12 ? Math.round(val * 1000) : Math.round(val)
  }
  if (typeof val === 'string' && val.trim()) {
    const num = Number(val)
    if (Number.isFinite(num) && num > 0) {
      return num < 1e12 ? Math.round(num * 1000) : Math.round(num)
    }
    const parsed = Date.parse(val)
    if (!Number.isNaN(parsed)) return parsed
  }
  return null
}

function dedupeCookies(list: CookieRecord[]): CookieRecord[] {
  const map = new Map<string, CookieRecord>()
  const now = Date.now()
  for (const c of list) {
    if (!c.name) continue
    if (c.expires !== null && c.expires <= now) continue
    map.set(`${c.name}\0${c.domain}\0${c.path}`, c)
  }
  return [...map.values()]
}

function missingImportantAuthCookies(cookies: CookieRecord[]): string[] {
  const names = new Set(cookies.map((c) => c.name.toLowerCase()))
  const missing: string[] = []
  if (!names.has('uid') && !names.has('_uid')) missing.push('UID/_uid')
  if (!names.has('_d')) missing.push('_d')
  if (!names.has('vc3') && !names.has('uf')) missing.push('vc3/uf')
  return missing
}

function parseCookiePairs(cookieHeader: string, sourceHost?: string): CookieRecord[] {
  const cleaned = cookieHeader
    .trim()
    .replace(/^cookie\s*:\s*/i, '')
    .replace(/^["']|["']$/g, '')
    .trim()
  if (!cleaned) return []

  const results: CookieRecord[] = []
  for (const segment of cleaned.split(/[;\r\n]+/)) {
    const part = segment.trim()
    if (!part) continue
    const eq = part.indexOf('=')
    if (eq <= 0) continue
    const name = part.slice(0, eq).trim()
    const value = part.slice(eq + 1).trim()
    if (!name || !/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(name)) continue

    if (isHostScopedCookie(name)) {
      // 无具体域名时跳过网关/会话类 Cookie，避免污染根域 chaoxing.com 与 dgsx 的 JSESSIONID 冲突
      if (!sourceHost || !isChaoxingDomain(sourceHost)) continue
      results.push({ name, value, domain: sourceHost.toLowerCase(), path: '/', expires: null, secure: false, httpOnly: false })
    } else {
      results.push({ name, value, domain: 'chaoxing.com', path: '/', expires: null, secure: false, httpOnly: false })
    }
  }
  return dedupeCookies(results)
}

function tryParseJsonImport(trimmed: string): ParsedCookieImport | null {
  if (!trimmed.startsWith('[') && !trimmed.startsWith('{')) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    return null
  }

  const items: unknown[] | null = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as { cookies?: unknown }).cookies)
      ? ((parsed as { cookies: unknown[] }).cookies)
      : null

  if (items) {
    const records: CookieRecord[] = []
    for (const item of items) {
      if (!item || typeof item !== 'object') continue
      const obj = item as Record<string, unknown>
      const name = typeof obj.name === 'string' ? obj.name.trim() : ''
      const value = typeof obj.value === 'string' ? obj.value : obj.value !== undefined && obj.value !== null ? String(obj.value) : ''
      if (!name) continue
      const rawDomain = typeof obj.domain === 'string' ? obj.domain.replace(/^\./, '').toLowerCase() : 'chaoxing.com'
      if (!isChaoxingDomain(rawDomain)) continue
      const path = typeof obj.path === 'string' && obj.path.trim() ? obj.path.trim() : '/'
      const expires = normalizeExpiry(obj.expirationDate ?? obj.expires)
      records.push({
        name,
        value,
        domain: rawDomain,
        path,
        expires,
        secure: Boolean(obj.secure),
        httpOnly: Boolean(obj.httpOnly),
      })
    }
    const cookies = dedupeCookies(records)
    return { cookies, format: 'json', missingAuthNames: missingImportantAuthCookies(cookies) }
  }

  if (parsed && typeof parsed === 'object') {
    const pairs = Object.entries(parsed as Record<string, unknown>)
      .filter(([, v]) => typeof v === 'string' || typeof v === 'number')
      .map(([k, v]) => `${k}=${String(v)}`)
      .join('; ')
    const cookies = parseCookiePairs(pairs)
    return { cookies, format: 'json', missingAuthNames: missingImportantAuthCookies(cookies) }
  }
  return null
}

function tryParseCurlImport(raw: string): ParsedCookieImport | null {
  if (!/(?:^|\s)curl(?:\.exe)?\s/i.test(raw) && !/(?:^|\s)(?:-H|--header|-b|--cookie)\s/i.test(raw)) {
    return null
  }
  // 还原 bash / Windows cmd 续行与转义
  const normalized = raw
    .replace(/\\\r?\n/g, ' ')
    .replace(/\^\r?\n/g, ' ')
    .replace(/\^([&|^<>%"'])/g, '$1')

  const urlMatch = normalized.match(/https?:\/\/([A-Za-z0-9.-]+\.chaoxing\.com)(?:[/'":?&\s]|$)/i)
  const sourceHost = urlMatch?.[1]?.toLowerCase()

  const extracted: string[] = []
  // -b '...' / --cookie '...'
  for (const m of normalized.matchAll(/(?:^|\s)(?:-b|--cookie)\s+(?:'([^']*)'|"([^"]*)")/gi)) {
    const val = m[1] ?? m[2]
    if (val) extracted.push(val)
  }
  // -H 'cookie: ...' / --header "Cookie: ..."
  for (const m of normalized.matchAll(/(?:^|\s)(?:-H|--header)\s+(?:'([^']*)'|"([^"]*)")/gi)) {
    const header = m[1] ?? m[2] ?? ''
    if (/^cookie\s*:/i.test(header.trim())) {
      extracted.push(header.trim().replace(/^cookie\s*:\s*/i, ''))
    }
  }

  if (extracted.length === 0) return null
  const cookies = parseCookiePairs(extracted.join('; '), sourceHost)
  return { cookies, sourceHost, format: 'curl', missingAuthNames: missingImportantAuthCookies(cookies) }
}

function tryParseTabSeparated(raw: string): ParsedCookieImport | null {
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.trim() && !l.trim().startsWith('#'))
  if (lines.length === 0 || !lines.some((l) => l.includes('\t'))) return null

  const netscape: CookieRecord[] = []
  const devtools: CookieRecord[] = []

  for (const line of lines) {
    const cols = line.split('\t')
    // Netscape cookies.txt: domain \t flag \t path \t secure \t expires \t name \t value
    if (cols.length >= 7 && /^(true|false)$/i.test(cols[1]!.trim()) && isChaoxingDomain(cols[0]!.trim())) {
      const domain = cols[0]!.trim().replace(/^\./, '').toLowerCase()
      const path = cols[2]!.trim() || '/'
      const secure = cols[3]!.trim().toLowerCase() === 'true'
      const expires = normalizeExpiry(cols[4]!.trim())
      const name = cols[5]!.trim()
      const value = cols[6]!.trim()
      if (name) netscape.push({ name, value, domain, path, expires, secure, httpOnly: false })
      continue
    }
    // Chrome DevTools Application -> Cookies 复制的行: name \t value \t domain \t path ...
    if (cols.length >= 3 && isChaoxingDomain(cols[2]!.trim())) {
      const name = cols[0]!.trim()
      const value = cols[1]!.trim()
      const domain = cols[2]!.trim().replace(/^\./, '').toLowerCase()
      const path = cols[3]?.trim() || '/'
      const expires = cols[4] ? normalizeExpiry(cols[4].trim()) : null
      if (name) devtools.push({ name, value, domain, path, expires, secure: false, httpOnly: false })
    }
  }

  if (netscape.length > 0) {
    const cookies = dedupeCookies(netscape)
    return { cookies, format: 'netscape', missingAuthNames: missingImportantAuthCookies(cookies) }
  }
  if (devtools.length > 0) {
    const cookies = dedupeCookies(devtools)
    return { cookies, format: 'devtools-table', missingAuthNames: missingImportantAuthCookies(cookies) }
  }
  return null
}

/**
 * 解析用户从浏览器导入的超星 Cookie：
 * 支持 Copy as cURL（推荐，含 HttpOnly）、Cookie 请求头字符串、Cookie-Editor JSON、Netscape cookies.txt、DevTools 表格行。
 */
export function parseImportedCookies(raw: string): ParsedCookieImport {
  const trimmed = raw.trim()
  if (!trimmed) return { cookies: [], format: 'header', missingAuthNames: ['UID/_uid', '_d', 'vc3/uf'] }

  const asJson = tryParseJsonImport(trimmed)
  if (asJson && asJson.cookies.length > 0) return asJson

  const asCurl = tryParseCurlImport(trimmed)
  if (asCurl && asCurl.cookies.length > 0) return asCurl

  const asTsv = tryParseTabSeparated(trimmed)
  if (asTsv && asTsv.cookies.length > 0) return asTsv

  const cookies = parseCookiePairs(trimmed)
  return { cookies, format: 'header', missingAuthNames: missingImportantAuthCookies(cookies) }
}
