import { CookieJar } from './cookie-jar'

export const DESKTOP_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
export const MOBILE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'

export interface FetchOptions {
  method?: string
  headers?: Record<string, string>
  body?: string
  ua?: string
  referer?: string
  timeout?: number
  maxRedirects?: number
}

export interface FetchResult {
  status: number
  headers: Headers
  url: string
  text: string
  buffer: Buffer
}

/** 手动跟随 30x，每一步都把 Set-Cookie 收进 CookieJar（跨域也一样）。 */
export async function fetchWithJar(jar: CookieJar, input: string, options: FetchOptions = {}): Promise<FetchResult> {
  let current = input
  let method = options.method?.toUpperCase() ?? 'GET'
  let body = options.body
  let referer = options.referer
  const extraHeaders: Record<string, string> = { ...(options.headers ?? {}) }
  const maxRedirects = options.maxRedirects ?? 10
  const trail: string[] = [input]

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const headers: Record<string, string> = {
      'user-agent': options.ua ?? MOBILE_UA,
      accept: 'text/html,application/xhtml+xml,application/json;q=0.9,image/*,*/*;q=0.8',
      'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
      ...extraHeaders,
    }
    if (referer && !headers.referer) headers.referer = referer
    const cookie = jar.headerFor(current)
    if (cookie) headers.cookie = cookie

    const res = await fetch(current, {
      method,
      headers,
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(options.timeout ?? 25_000),
    })
    jar.absorb(res.headers, current)

    const location = res.headers.get('location')
    if (location && [301, 302, 303, 307, 308].includes(res.status)) {
      const next = new URL(location, current).toString()
      trail.push(`${res.status} -> ${next}`)
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && method !== 'GET')) {
        method = 'GET'
        body = undefined
        for (const k of Object.keys(extraHeaders)) {
          if (k.toLowerCase() === 'content-type' || k.toLowerCase() === 'content-length') {
            delete extraHeaders[k]
          }
        }
      }
      referer = current
      current = next
      continue
    }

    const buffer = Buffer.from(await res.arrayBuffer())
    return { status: res.status, headers: res.headers, url: current, text: buffer.toString('utf8'), buffer }
  }

  console.warn('[upstream] redirect loop:', trail.join(' | '))
  const summary = trail.slice(0, 5).join(' -> ')
  throw new Error(`重定向次数过多：${summary}`)
}

export function formBody(fields: Record<string, string | number | undefined | null>): string {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined || value === null) continue
    params.set(key, String(value))
  }
  return params.toString()
}
