import { accountKey } from '../../utils/accounts'
import { listSavedAccounts, sessionFromEvent } from '../../utils/session'

export default defineEventHandler(async (event) => {
  const current = sessionFromEvent(event)
  const accounts = await listSavedAccounts(current?.id)
  return {
    ok: true,
    currentKey: current?.user ? accountKey(current.user) : null,
    accounts,
  }
})
