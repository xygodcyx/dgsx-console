import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import type { H3Event } from 'h3'
import type { ChaoxingUser, CookieRecord, DgsxState, MeResponse, SavedAccountSummary, SessionRecord } from '../../shared/types'
import { accountKey, listAccounts } from './accounts'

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

export function attachSessionCookie(event: H3Event, sessionId: string): void {
  setCookie(event, SESSION_COOKIE, sessionId, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    maxAge: TTL_MS / 1000,
  })
}

export function ensureSession(event: H3Event): SessionRecord {
  const existing = sessionFromEvent(event)
  if (existing) return existing
  const session = createSession()
  attachSessionCookie(event, session.id)
  return session
}

/**
 * 登录成功后绑定会话（多账号安全）：
 * - 若当前浏览器会话属于另一个账号，则保留原账号会话不动，另建/复用目标账号会话，避免覆盖原账号的自动签到态
 * - 自动清理同一账号（fid:uid）的重复旧会话，确保切换列表与自动签到始终使用最新登录态
 */
export function bindAuthenticatedSession(
  event: H3Event,
  params: {
    cookies: CookieRecord[]
    user: ChaoxingUser
    dgsx?: DgsxState
    clientIp?: string
  },
): SessionRecord {
  const map = loadCache()
  const targetKey = accountKey(params.user)
  const currentId = getCookie(event, SESSION_COOKIE)
  const current = findSession(currentId)

  let target: SessionRecord | null = null
  if (current && (!current.user || accountKey(current.user) === targetKey)) {
    target = current
  } else {
    // 查找该账号是否已有历史会话可原地刷新，否则新建独立会话
    const existing = [...map.values()]
      .filter((s) => s.user && accountKey(s.user) === targetKey)
      .sort((a, b) => b.updatedAt - a.updatedAt)[0]
    target = existing ?? createSession()
  }

  const now = Date.now()
  target.cookies = params.cookies.map((c) => ({ ...c }))
  target.user = params.user
  target.dgsx = params.dgsx
  if (params.clientIp) target.clientIp = params.clientIp
  target.qr = undefined
  target.updatedAt = now
  map.set(target.id, target)

  // 清理同账号的其它过期/重复会话
  for (const [id, s] of map.entries()) {
    if (id !== target.id && s.user && accountKey(s.user) === targetKey) {
      map.delete(id)
    }
  }

  attachSessionCookie(event, target.id)
  schedulePersist()
  return target
}

export function findSessionByAccountKey(key: string): SessionRecord | null {
  const now = Date.now()
  const matched = allSessions()
    .filter((s) => s.user && accountKey(s.user) === key && now - s.updatedAt < TTL_MS)
    .sort((a, b) => b.updatedAt - a.updatedAt)
  return matched[0] ?? null
}

export function removeAccountSessions(
  key: string,
  event?: H3Event,
): { removed: number; clearedCurrent: boolean } {
  const map = loadCache()
  const currentId = event ? getCookie(event, SESSION_COOKIE) : undefined
  let removed = 0
  let clearedCurrent = false
  for (const [id, s] of map.entries()) {
    if (s.user && accountKey(s.user) === key) {
      map.delete(id)
      removed += 1
      if (currentId && id === currentId) clearedCurrent = true
    }
  }
  if (removed > 0) schedulePersist()
  if (clearedCurrent && event) clearSessionCookie(event)
  return { removed, clearedCurrent }
}

/** 列出服务端当前仍有效的所有已登录账号（按 fid:uid 去重，合并账户备注与自动签到状态） */
export async function listSavedAccounts(currentSessionId?: string): Promise<SavedAccountSummary[]> {
  const now = Date.now()
  const byKey = new Map<string, SessionRecord>()
  for (const s of allSessions()) {
    if (!s.user || !s.user.uid) continue
    if (now - s.updatedAt >= TTL_MS) continue
    const key = accountKey(s.user)
    const prev = byKey.get(key)
    if (!prev || s.updatedAt > prev.updatedAt) {
      byKey.set(key, s)
    }
  }

  const accountRecords = await listAccounts()
  const accountMap = new Map(accountRecords.map((a) => [a.key, a]))

  const list: SavedAccountSummary[] = []
  for (const [key, s] of byKey.entries()) {
    const user = s.user!
    const acc = accountMap.get(key)
    list.push({
      key,
      sessionId: s.id,
      uid: user.uid,
      fid: user.fid,
      uname: user.uname || acc?.uname || '',
      realname: user.realname || acc?.realname,
      alias: acc?.alias,
      photoUrl: user.photoUrl || acc?.photoUrl,
      dgsxEntered: Boolean(s.dgsx?.entered),
      autoSignEnabled: acc?.autoSign.enabled ?? true,
      autoSignArmed: acc?.autoSign.armed ?? false,
      autoSignPaused: acc?.autoSign.paused ?? false,
      updatedAt: s.updatedAt,
      isCurrent: Boolean(currentSessionId && s.id === currentSessionId),
    })
  }

  return list.sort((a, b) => b.updatedAt - a.updatedAt)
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
