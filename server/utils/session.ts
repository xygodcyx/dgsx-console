import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import type { H3Event } from 'h3'
import type { MeResponse, SessionRecord } from '../../shared/types'

export const SESSION_COOKIE = 'dgsx_sid'
const TTL_MS = 7 * 24 * 60 * 60 * 1000
const DATA_DIR = join(process.cwd(), '.data')
const SESSIONS_FILE = join(DATA_DIR, 'sessions.json')

let cache: Map<string, SessionRecord> | null = null
let persistTimer: NodeJS.Timeout | null = null

function loadCache(): Map<string, SessionRecord> {
  if (cache) return cache
  cache = new Map()
  try {
    const raw = JSON.parse(readFileSync(SESSIONS_FILE, 'utf8')) as { sessions?: SessionRecord[] }
    const now = Date.now()
    for (const session of raw.sessions ?? []) {
      if (now - session.updatedAt < TTL_MS) cache.set(session.id, session)
    }
  } catch {
    // 首次运行 / 文件损坏都从空会话表开始
  }
  return cache
}

function persistNow(): void {
  const map = loadCache()
  const now = Date.now()
  const sessions = [...map.values()].filter((s) => now - s.updatedAt < TTL_MS)
  try {
    mkdirSync(DATA_DIR, { recursive: true })
    const tmp = `${SESSIONS_FILE}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify({ sessions }, null, 2), 'utf8')
    renameSync(tmp, SESSIONS_FILE)
  } catch {
    // 落盘失败不阻塞请求；下次修改再试
  }
}

export function schedulePersist(): void {
  if (persistTimer) return
  persistTimer = setTimeout(() => {
    persistTimer = null
    persistNow()
  }, 300)
  persistTimer.unref?.()
}

export function flushPersist(): void {
  if (persistTimer) {
    clearTimeout(persistTimer)
    persistTimer = null
  }
  persistNow()
}

export function createSession(): SessionRecord {
  const now = Date.now()
  const session: SessionRecord = {
    id: randomBytes(16).toString('hex'),
    createdAt: now,
    updatedAt: now,
    cookies: [],
  }
  loadCache().set(session.id, session)
  schedulePersist()
  return session
}

export function allSessions(): SessionRecord[] {
  return [...loadCache().values()]
}

export function findSession(id: string | undefined): SessionRecord | null {
  if (!id) return null
  const session = loadCache().get(id) ?? null
  if (!session) return null
  if (Date.now() - session.updatedAt > TTL_MS) {
    loadCache().delete(id)
    schedulePersist()
    return null
  }
  return session
}

export function sessionFromEvent(event: H3Event): SessionRecord | null {
  const id = getCookie(event, SESSION_COOKIE)
  const session = findSession(id)
  if (session) {
    session.updatedAt = Date.now()
    schedulePersist()
  }
  return session
}

export function ensureSession(event: H3Event): SessionRecord {
  const existing = sessionFromEvent(event)
  if (existing) return existing
  const session = createSession()
  setCookie(event, SESSION_COOKIE, session.id, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    maxAge: TTL_MS / 1000,
  })
  return session
}

export function touchSession(session: SessionRecord): void {
  session.updatedAt = Date.now()
  schedulePersist()
}

/** 只清浏览器里的会话 cookie，服务端会话保留（自动签到还需要它） */
export function clearSessionCookie(event: H3Event): void {
  deleteCookie(event, SESSION_COOKIE, { path: '/' })
}

export function destroySession(event: H3Event): void {
  const id = getCookie(event, SESSION_COOKIE)
  if (id) {
    loadCache().delete(id)
    schedulePersist()
  }
  deleteCookie(event, SESSION_COOKIE, { path: '/' })
}

export function publicSession(session: SessionRecord | null): MeResponse {
  if (!session) return { authenticated: false }
  return {
    authenticated: Boolean(session.user),
    user: session.user,
    dgsx: session.dgsx,
  }
}
