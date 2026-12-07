import http from 'node:http'
import https from 'node:https'
import type { Socket } from 'node:net'
import tls from 'node:tls'
import { brotliDecompressSync, gunzipSync, inflateRawSync, inflateSync } from 'node:zlib'
import type { H3Event } from 'h3'
import { CookieJar } from './cookie-jar'

export const DESKTOP_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
export const MOBILE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'

export type FetchKind = 'document' | 'xhr' | 'image'

export interface FetchOptions {
  method?: string
  headers?: Record<string, string>
  body?: string
  ua?: string
  referer?: string
  origin?: string
  /** 请求语义类型：自动补全与真实浏览器一致的 Accept / Sec-Fetch-* / Sec-Ch-Ua* 头 */
  kind?: FetchKind
  /** 可选：浏览器公网 IPv4，用于透传 X-Forwarded-For / X-Real-IP */
  clientIp?: string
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

export class UpstreamBlockedError extends Error {
  code = 'UPSTREAM_BLOCKED' as const
  status: number
  fromUrl: string
  blockedUrl: string

  constructor(fromUrl: string, blockedUrl: string, status: number, viaProxy: boolean) {
    const hint = viaProxy
      ? '当前 UPSTREAM_PROXY 出口 IP 也被超星拦截，请更换国内住宅或未被封禁的代理节点。'
      : '已补全浏览器请求来源头；若本地正常、仅服务器报错，说明当前服务器出口 IP 被超星 passport 网关封禁（常见于海外或云厂商机房 IP），请在 .env 中配置国内代理 UPSTREAM_PROXY（如 http://user:pass@host:port）后重启服务。'
    super(`超星风控拦截（403：${fromUrl} -> ${status} -> ${blockedUrl}）。${hint}`)
    this.name = 'UpstreamBlockedError'
    this.status = status
    this.fromUrl = fromUrl
    this.blockedUrl = blockedUrl
  }
}

const CANONICAL_HEADER_NAMES: Record<string, string> = {
  accept: 'Accept',
  'accept-encoding': 'Accept-Encoding',
  'accept-language': 'Accept-Language',
  authorization: 'Authorization',
  'cache-control': 'Cache-Control',
  connection: 'Connection',
  'content-length': 'Content-Length',
  'content-type': 'Content-Type',
  cookie: 'Cookie',
  origin: 'Origin',
  pragma: 'Pragma',
  referer: 'Referer',
  'sec-ch-ua': 'Sec-Ch-Ua',
  'sec-ch-ua-mobile': 'Sec-Ch-Ua-Mobile',
  'sec-ch-ua-platform': 'Sec-Ch-Ua-Platform',
  'sec-fetch-dest': 'Sec-Fetch-Dest',
  'sec-fetch-mode': 'Sec-Fetch-Mode',
  'sec-fetch-site': 'Sec-Fetch-Site',
  'sec-fetch-user': 'Sec-Fetch-User',
  'upgrade-insecure-requests': 'Upgrade-Insecure-Requests',
  'user-agent': 'User-Agent',
  'x-forwarded-for': 'X-Forwarded-For',
  'x-real-ip': 'X-Real-IP',
  'x-requested-with': 'X-Requested-With',
}

function canonicalHeaderName(name: string): string {
  const lower = name.toLowerCase()
  return CANONICAL_HEADER_NAMES[lower] ?? name
}

function isLoopbackHost(hostname: string): boolean {
  const h = hostname.replace(/^\[|\]$/g, '').toLowerCase()
  return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '0.0.0.0' || h.endsWith('.localhost')
}

export function normalizePublicIpv4(raw?: string | null): string | undefined {
  if (!raw) return undefined
  for (const segment of raw.split(',')) {
    let candidate = segment.trim()
    if (!candidate) continue
    if (candidate.startsWith('::ffff:')) candidate = candidate.slice(7)
    // 去掉可能带的端口（如 1.2.3.4:12345）
    const portMatch = /^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/.exec(candidate)
    if (portMatch?.[1]) candidate = portMatch[1]

    const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(candidate)
    if (!match) continue
    const a = Number(match[1])
    const b = Number(match[2])
    const c = Number(match[3])
    const d = Number(match[4])
    if (a > 255 || b > 255 || c > 255 || d > 255) continue
    // 排除回环、内网、CGNAT、链路本地、保留段
    if (a === 0 || a === 10 || a === 127 || a >= 224) continue
    if (a === 100 && b >= 64 && b <= 127) continue
    if (a === 169 && b === 254) continue
    if (a === 172 && b >= 16 && b <= 31) continue
    if (a === 192 && b === 168) continue
    if (a === 192 && b === 0 && (c === 0 || c === 2)) continue
    if (a === 198 && (b === 18 || b === 19)) continue
    return `${a}.${b}.${c}.${d}`
  }
  return undefined
}

/** 从入站 Nitro 请求中提取用户浏览器的公网 IPv4（本地开发 127.0.0.1 返回 undefined） */
export function extractClientIp(event: H3Event): string | undefined {
  const headers = event.node.req.headers
  const pick = (name: string): string | undefined => {
    const val = headers[name]
    return Array.isArray(val) ? val.join(',') : val
  }
  return (
    normalizePublicIpv4(pick('cf-connecting-ip')) ??
    normalizePublicIpv4(pick('true-client-ip')) ??
    normalizePublicIpv4(pick('x-real-ip')) ??
    normalizePublicIpv4(pick('x-forwarded-for')) ??
    normalizePublicIpv4(event.node.req.socket?.remoteAddress)
  )
}

function resolveClientIp(explicit?: string): string | undefined {
  const envVal = (process.env.UPSTREAM_CLIENT_IP ?? '').trim()
  if (envVal) {
    if (/^(none|off|false|0)$/i.test(envVal)) return undefined
    return normalizePublicIpv4(envVal)
  }
  return normalizePublicIpv4(explicit)
}

function matchesNoProxy(hostname: string, port: number): boolean {
  const raw = (process.env.NO_PROXY || process.env.no_proxy || '').trim()
  if (!raw) return false
  const host = hostname.toLowerCase()
  for (const item of raw.split(',')) {
    const entry = item.trim().toLowerCase()
    if (!entry) continue
    if (entry === '*') return true
    const [ruleHost, rulePort] = entry.split(':')
    if (!ruleHost) continue
    if (rulePort && Number(rulePort) !== port) continue
    const clean = ruleHost.replace(/^\./, '')
    if (host === clean || host.endsWith(`.${clean}`)) return true
  }
  return false
}

function resolveProxyUrl(target: URL): URL | null {
  if (isLoopbackHost(target.hostname)) return null
  const targetPort = target.port ? Number(target.port) : target.protocol === 'https:' ? 443 : 80
  if (matchesNoProxy(target.hostname, targetPort)) return null

  const raw =
    process.env.UPSTREAM_PROXY ||
    (target.protocol === 'https:'
      ? process.env.HTTPS_PROXY || process.env.https_proxy
      : process.env.HTTP_PROXY || process.env.http_proxy) ||
    process.env.ALL_PROXY ||
    process.env.all_proxy ||
    ''
  const trimmed = raw.trim()
  if (!trimmed) return null

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error(`UPSTREAM_PROXY 配置格式无效：${trimmed}`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`UPSTREAM_PROXY 仅支持 http:// 或 https:// 代理，当前为：${parsed.protocol}`)
  }
  return parsed
}

function registrableSite(hostname: string): string {
  const parts = hostname.toLowerCase().split('.').filter(Boolean)
  if (parts.length <= 2) return parts.join('.')
  return parts.slice(-2).join('.')
}

function computeSecFetchSite(targetUrl: string, refererUrl?: string): 'none' | 'same-origin' | 'same-site' | 'cross-site' {
  if (!refererUrl) return 'none'
  try {
    const target = new URL(targetUrl)
    const referer = new URL(refererUrl)
    if (target.origin === referer.origin) return 'same-origin'
    if (registrableSite(target.hostname) === registrableSite(referer.hostname)) return 'same-site'
    return 'cross-site'
  } catch {
    return 'none'
  }
}

function inferKind(extraHeaders: Record<string, string>): FetchKind {
  if (extraHeaders['x-requested-with']?.toLowerCase() === 'xmlhttprequest') return 'xhr'
  if (extraHeaders.accept?.toLowerCase().startsWith('image/')) return 'image'
  return 'document'
}

function isChaoxingForbiddenUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl)
    return (
      u.hostname.toLowerCase().endsWith('.chaoxing.com') &&
      /\/views\/error\/passport403(\.html)?$/i.test(u.pathname)
    )
  } catch {
    return false
  }
}

function buildHeaders(params: {
  url: string
  method: string
  ua: string
  kind: FetchKind
  referer?: string
  origin?: string
  cookie?: string
  body?: string
  clientIp?: string
  extraHeaders: Record<string, string>
}): Record<string, string> {
  const { url, method, ua, kind, referer, origin, cookie, body, clientIp, extraHeaders } = params
  const isChrome = ua.includes('Chrome/')
  const isMobile = /iPhone|Android|Mobile/i.test(ua)
  const target = new URL(url)
  const secFetchSite = computeSecFetchSite(url, referer)

  const lower: Record<string, string> = {
    'user-agent': ua,
    'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
    'accept-encoding': 'gzip, deflate, br',
    connection: 'keep-alive',
  }

  if (isChrome) {
    lower['sec-ch-ua'] = '"Google Chrome";v="131", "Chromium";v="131", "Not_A Brand";v="24"'
    lower['sec-ch-ua-mobile'] = isMobile ? '?1' : '?0'
    lower['sec-ch-ua-platform'] = isMobile ? '"Android"' : '"macOS"'
  }

  if (kind === 'document') {
    lower.accept =
      'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7'
    lower['upgrade-insecure-requests'] = '1'
    lower['sec-fetch-site'] = secFetchSite
    lower['sec-fetch-mode'] = 'navigate'
    lower['sec-fetch-user'] = '?1'
    lower['sec-fetch-dest'] = 'document'
  } else if (kind === 'xhr') {
    lower.accept = 'application/json, text/javascript, */*; q=0.01'
    lower['x-requested-with'] = 'XMLHttpRequest'
    lower['sec-fetch-site'] = secFetchSite
    lower['sec-fetch-mode'] = 'cors'
    lower['sec-fetch-dest'] = 'empty'
  } else if (kind === 'image') {
    lower.accept = 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8'
    lower['sec-fetch-site'] = secFetchSite
    lower['sec-fetch-mode'] = 'no-cors'
    lower['sec-fetch-dest'] = 'image'
  }

  // 显式透传的请求头覆盖默认值
  for (const [k, v] of Object.entries(extraHeaders)) {
    lower[k.toLowerCase()] = v
  }

  if (referer && !lower.referer) lower.referer = referer

  if (origin && !lower.origin) {
    lower.origin = origin
  } else if (!lower.origin && method !== 'GET' && method !== 'HEAD') {
    try {
      lower.origin = referer ? new URL(referer).origin : target.origin
    } catch {
      lower.origin = target.origin
    }
  }

  if (clientIp && !isLoopbackHost(target.hostname)) {
    if (!lower['x-forwarded-for']) lower['x-forwarded-for'] = clientIp
    if (!lower['x-real-ip']) lower['x-real-ip'] = clientIp
  }

  if (cookie) lower.cookie = cookie

  if (body !== undefined) {
    lower['content-length'] = String(Buffer.byteLength(body, 'utf8'))
  } else if (method === 'POST' || method === 'PUT' || method === 'PATCH') {
    lower['content-length'] = '0'
  }

  // 还原与真实浏览器一致的 Header 大小写，避免 Node fetch(undici) 强制覆写 sec-fetch-mode
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(lower)) {
    if (v === undefined || v === '') continue
    out[canonicalHeaderName(k)] = v
  }
  return out
}

function decompressBody(raw: Buffer, encoding: string | undefined, status: number, method: string): Buffer {
  if (raw.length === 0 || status === 204 || status === 304 || method === 'HEAD') return raw
  const enc = (encoding ?? '').trim().toLowerCase()
  if (!enc || enc === 'identity') return raw
  try {
    if (enc === 'gzip' || enc === 'x-gzip') return gunzipSync(raw)
    if (enc === 'br') return brotliDecompressSync(raw)
    if (enc === 'deflate') {
      try {
        return inflateSync(raw)
      } catch {
        return inflateRawSync(raw)
      }
    }
  } catch {
    return raw
  }
  return raw
}

function toWebHeaders(rawHeaders: http.IncomingHttpHeaders): Headers {
  const headers = new Headers()
  for (const [key, value] of Object.entries(rawHeaders)) {
    if (value === undefined) continue
    if (Array.isArray(value)) {
      for (const item of value) headers.append(key, item)
    } else {
      headers.set(key, value)
    }
  }
  return headers
}

function proxyAuthHeader(proxyUrl: URL): string | undefined {
  if (!proxyUrl.username && !proxyUrl.password) return undefined
  const user = decodeURIComponent(proxyUrl.username)
  const pass = decodeURIComponent(proxyUrl.password)
  return `Basic ${Buffer.from(`${user}:${pass}`, 'utf8').toString('base64')}`
}

function openConnectTunnel(proxyUrl: URL, targetHost: string, targetPort: number, timeoutMs: number): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const isHttpsProxy = proxyUrl.protocol === 'https:'
    const transport = isHttpsProxy ? https : http
    const proxyPort = proxyUrl.port ? Number(proxyUrl.port) : isHttpsProxy ? 443 : 80
    const headers: Record<string, string> = {
      Host: `${targetHost}:${targetPort}`,
      'Proxy-Connection': 'Keep-Alive',
    }
    const auth = proxyAuthHeader(proxyUrl)
    if (auth) headers['Proxy-Authorization'] = auth

    let settled = false
    const finish = (err: Error | null, socket?: Socket) => {
      if (settled) return
      settled = true
      if (err) reject(err)
      else resolve(socket!)
    }

    const req = transport.request({
      hostname: proxyUrl.hostname,
      port: proxyPort,
      method: 'CONNECT',
      path: `${targetHost}:${targetPort}`,
      headers,
      agent: false,
    })

    req.setTimeout(timeoutMs, () => {
      req.destroy()
      finish(new Error(`代理 CONNECT 超时（${proxyUrl.host}）`))
    })

    req.on('connect', (proxyRes, socket, head) => {
      if (proxyRes.statusCode !== 200) {
        socket.destroy()
        finish(new Error(`代理拒绝建立隧道（HTTP ${proxyRes.statusCode ?? 0}）`))
        return
      }
      if (head.length > 0) socket.unshift(head)
      finish(null, socket)
    })

    req.on('error', (err) => {
      finish(new Error(`连接代理失败（${proxyUrl.host}）：${err.message}`))
    })

    req.end()
  })
}

async function sendOnce(
  target: URL,
  method: string,
  headers: Record<string, string>,
  body: string | undefined,
  timeoutMs: number,
  proxyUrl: URL | null,
): Promise<{ status: number; headers: Headers; buffer: Buffer }> {
  const isHttps = target.protocol === 'https:'
  const targetPort = target.port ? Number(target.port) : isHttps ? 443 : 80

  let tlsSocket: tls.TLSSocket | undefined
  let tunnelSocket: Socket | undefined

  if (proxyUrl && isHttps) {
    tunnelSocket = await openConnectTunnel(proxyUrl, target.hostname, targetPort, timeoutMs)
  }

  return await new Promise((resolve, reject) => {
    let settled = false
    const done = (err: Error | null, result?: { status: number; headers: Headers; buffer: Buffer }) => {
      if (settled) return
      settled = true
      if (err) {
        tlsSocket?.destroy()
        tunnelSocket?.destroy()
        reject(err)
      } else {
        // 代理隧道为单次连接（agent: false），响应结束后立即关闭释放句柄
        if (proxyUrl) {
          tlsSocket?.end()
          tunnelSocket?.end()
        }
        resolve(result!)
      }
    }

    const reqHeaders = proxyUrl ? { ...headers, Connection: 'close' } : headers

    let req: http.ClientRequest
    if (proxyUrl && !isHttps) {
      // HTTP 目标走正向代理请求
      const isHttpsProxy = proxyUrl.protocol === 'https:'
      const proxyPort = proxyUrl.port ? Number(proxyUrl.port) : isHttpsProxy ? 443 : 80
      const auth = proxyAuthHeader(proxyUrl)
      const proxyHeaders: Record<string, string> = {
        ...reqHeaders,
        Host: target.host,
        ...(auth ? { 'Proxy-Authorization': auth } : {}),
      }
      req = (isHttpsProxy ? https : http).request({
        hostname: proxyUrl.hostname,
        port: proxyPort,
        method,
        path: target.toString(),
        headers: proxyHeaders,
        agent: false,
      })
    } else if (isHttps) {
      req = https.request({
        hostname: target.hostname,
        port: targetPort,
        method,
        path: `${target.pathname}${target.search}`,
        headers: reqHeaders,
        ...(tunnelSocket
          ? {
              createConnection: () => {
                tlsSocket = tls.connect({
                  socket: tunnelSocket!,
                  servername: target.hostname,
                })
                return tlsSocket
              },
              agent: false,
            }
          : {}),
      })
    } else {
      req = http.request({
        hostname: target.hostname,
        port: targetPort,
        method,
        path: `${target.pathname}${target.search}`,
        headers: reqHeaders,
      })
    }

    req.setTimeout(timeoutMs, () => {
      req.destroy()
      done(new Error(`请求超时（${timeoutMs}ms）：${target.origin}${target.pathname}`))
    })

    req.on('response', (res) => {
      const chunks: Buffer[] = []
      res.on('data', (chunk: Buffer | string) => {
        chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
      })
      res.on('error', (err) => done(err))
      res.on('end', () => {
        const status = res.statusCode ?? 0
        const raw = Buffer.concat(chunks)
        const buffer = decompressBody(raw, res.headers['content-encoding'], status, method)
        done(null, { status, headers: toWebHeaders(res.headers), buffer })
      })
    })

    req.on('error', (err) => done(err))

    if (body !== undefined) {
      req.write(body, 'utf8')
    }
    req.end()
  })
}

/**
 * 手动跟随 30x，每一步都把 Set-Cookie 收进 CookieJar（跨域也一样）。
 * 使用 Node 原生 http/https 发送，完整伪造浏览器请求来源头（Origin / Referer / Sec-Fetch-* / Sec-Ch-Ua*），
 * 避免 undici fetch 强制改写 sec-fetch-mode: cors，并原生支持 UPSTREAM_PROXY 代理。
 */
export async function fetchWithJar(jar: CookieJar, input: string, options: FetchOptions = {}): Promise<FetchResult> {
  let current = input
  let method = options.method?.toUpperCase() ?? 'GET'
  let body = options.body
  let referer = options.referer
  let origin = options.origin
  const extraHeaders: Record<string, string> = {}
  for (const [k, v] of Object.entries(options.headers ?? {})) {
    extraHeaders[k.toLowerCase()] = v
  }
  let kind: FetchKind = options.kind ?? inferKind(extraHeaders)
  const ua = options.ua ?? MOBILE_UA
  const clientIp = resolveClientIp(options.clientIp ?? jar.clientIp)
  const timeoutMs = options.timeout ?? 25_000
  const maxRedirects = options.maxRedirects ?? 10
  const trail: string[] = [input]
  const seenStates = new Set<string>()

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const target = new URL(current)
    const proxyUrl = resolveProxyUrl(target)
    const cookie = jar.headerFor(current)
    const stateKey = `${method} ${current} ${cookie}`
    const headers = buildHeaders({
      url: current,
      method,
      ua,
      kind,
      referer,
      origin,
      cookie: cookie || undefined,
      body,
      clientIp,
      extraHeaders,
    })

    const res = await sendOnce(target, method, headers, body, timeoutMs, proxyUrl)
    jar.absorb(res.headers, current)

    const location = res.headers.get('location')
    if (location && [301, 302, 303, 307, 308].includes(res.status)) {
      const next = new URL(location, current).toString()
      trail.push(`${res.status} -> ${next}`)

      // 命中超星 passport403 拦截页直接中止，避免陷入 403 页自重定向死循环
      if (isChaoxingForbiddenUrl(next)) {
        console.warn('[upstream] chaoxing 403 block:', trail.join(' | '))
        throw new UpstreamBlockedError(current, next, res.status, Boolean(proxyUrl))
      }

      // 检测自重定向或状态未变化循环
      const nextCookie = jar.headerFor(next)
      const nextMethod = res.status === 303 || ((res.status === 301 || res.status === 302) && method !== 'GET') ? 'GET' : method
      const nextStateKey = `${nextMethod} ${next} ${nextCookie}`
      if (seenStates.has(nextStateKey) || (next === current && nextStateKey === stateKey)) {
        console.warn('[upstream] redirect loop detected early:', trail.join(' | '))
        throw new Error(`检测到重定向死循环：${trail.slice(0, 5).join(' -> ')}`)
      }
      seenStates.add(stateKey)

      const crossOrigin = new URL(next).origin !== target.origin
      if (nextMethod !== method) {
        method = nextMethod
        body = undefined
        kind = 'document'
        origin = undefined
        for (const k of [
          'content-type',
          'content-length',
          'origin',
          'x-requested-with',
          'accept',
          'sec-fetch-dest',
          'sec-fetch-mode',
          'sec-fetch-site',
          'sec-fetch-user',
        ]) {
          delete extraHeaders[k]
        }
      } else if (crossOrigin) {
        origin = undefined
        for (const k of ['origin', 'x-requested-with', 'authorization']) {
          delete extraHeaders[k]
        }
      }

      referer = current
      current = next
      continue
    }

    return { status: res.status, headers: res.headers, url: current, text: res.buffer.toString('utf8'), buffer: res.buffer }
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
