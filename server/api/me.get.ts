import { publicSession, sessionFromEvent } from '../utils/session'

export default defineEventHandler((event) => {
  return publicSession(sessionFromEvent(event))
})
