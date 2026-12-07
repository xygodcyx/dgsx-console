import { removeAccountSessions } from '../../utils/session'

interface RemoveBody {
  key?: string
}

export default defineEventHandler(async (event) => {
  const body = await readBody<RemoveBody>(event).catch(() => null)
  const key = body?.key?.trim()
  if (!key) return { ok: false, message: '缺少账号标识' }
  const result = removeAccountSessions(key, event)
  return { ok: true, ...result }
})
