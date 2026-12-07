import { cancelPlaywrightSession } from '../../../utils/playwright-auth'

export default defineEventHandler(async (event) => {
  const key = getRouterParam(event, 'key')
  const canceled = await cancelPlaywrightSession(key)
  return { ok: true, canceled }
})
