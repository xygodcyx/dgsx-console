import type { CookieRecord, QrStatus } from '../../shared/types'

export interface PendingQrLogin {
  key: string
  uuid: string
  enc: string
  image: string
  cookies: CookieRecord[]
  clientIp?: string
  createdAt: number
  status: QrStatus
}

const TTL_MS = 10 * 60 * 1000
const store = new Map<string, PendingQrLogin>()

function prune(): void {
  const now = Date.now()
  for (const [k, v] of store.entries()) {
    if (now - v.createdAt > TTL_MS) store.delete(k)
  }
}

export function putPendingQr(item: PendingQrLogin): void {
  prune()
  store.set(item.key, item)
}

export function getPendingQr(key: string | undefined): PendingQrLogin | null {
  prune()
  if (!key) return null
  return store.get(key) ?? null
}

export function deletePendingQr(key: string): void {
  store.delete(key)
}
