import { getPlaywrightStatus } from '../../../utils/playwright-auth'

export default defineEventHandler(async () => {
  return await getPlaywrightStatus()
})
