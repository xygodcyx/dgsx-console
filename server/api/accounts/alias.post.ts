import { setAccountAlias } from '../../utils/accounts'
import { findSessionByAccountKey } from '../../utils/session'

interface AliasBody {
  key?: string
  alias?: string
}

export default defineEventHandler(async (event) => {
  const body = await readBody<AliasBody>(event).catch(() => null)
  const key = body?.key?.trim()
  if (!key) return { ok: false, message: '缺少账号标识' }
  const session = findSessionByAccountKey(key)
  const updated = await setAccountAlias(key, body?.alias ?? '', session?.user)
  if (!updated) {
    return { ok: false, message: '未找到该账号记录' }
  }
  return { ok: true, key, alias: updated.alias ?? '' }
})
