import { reverseAddress } from '../../utils/geo-proxy'

export default defineEventHandler(async (event) => {
  const query = getQuery(event)
  const lat = Number(query.lat)
  const lon = Number(query.lon)
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    return { ok: false, message: '经纬度不合法' }
  }
  try {
    const address = await reverseAddress(lat, lon)
    return { ok: Boolean(address), address }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) }
  }
})
