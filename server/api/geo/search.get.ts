import { searchPlaces } from '../../utils/geo-proxy'

export default defineEventHandler(async (event) => {
  const q = String(getQuery(event).q ?? '').trim()
  if (q.length < 2) return { ok: true, places: [], provider: 'none' }
  try {
    const result = await searchPlaces(q)
    return { ok: true, ...result }
  } catch (error) {
    return { ok: false, places: [], message: error instanceof Error ? error.message : String(error) }
  }
})
