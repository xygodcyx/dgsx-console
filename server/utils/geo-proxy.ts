import type { GeoPlace } from '../../shared/types'

const UA = 'dgsx-console/1.0 (personal use; geocoding only)'
const NOMINATIM = 'https://nominatim.openstreetmap.org'
const PHOTON = 'https://photon.komoot.io'

const searchCache = new Map<string, { at: number; places: GeoPlace[] }>()
const reverseCache = new Map<string, { at: number; address: string }>()
const CACHE_TTL = 10 * 60 * 1000

let lastNominatimCall = 0
async function respectNominatimRate(): Promise<void> {
  const wait = Math.max(0, 1200 - (Date.now() - lastNominatimCall))
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait))
  lastNominatimCall = Date.now()
}

let lastPhotonCall = 0
async function respectPhotonRate(): Promise<void> {
  const wait = Math.max(0, 800 - (Date.now() - lastPhotonCall))
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait))
  lastPhotonCall = Date.now()
}

interface NominatimItem {
  display_name?: string
  lat?: string
  lon?: string
  type?: string
}

async function nominatimSearch(query: string): Promise<GeoPlace[]> {
  await respectNominatimRate()
  const url = `${NOMINATIM}/search?format=jsonv2&limit=6&accept-language=zh-CN&q=${encodeURIComponent(query)}`
  const res = await fetch(url, {
    headers: { 'user-agent': UA, accept: 'application/json' },
    signal: AbortSignal.timeout(12_000),
  })
  if (!res.ok) throw new Error(`Nominatim ${res.status}`)
  const items = (await res.json()) as NominatimItem[]
  return items
    .filter((item) => item.lat && item.lon && item.display_name)
    .map((item) => ({
      displayName: String(item.display_name),
      lat: Number(item.lat),
      lon: Number(item.lon),
      type: item.type,
    }))
}

interface PhotonFeature {
  geometry?: { coordinates?: [number, number] }
  properties?: {
    name?: string
    street?: string
    housenumber?: string
    city?: string
    district?: string
    state?: string
    country?: string
    osm_value?: string
    type?: string
  }
}

async function photonSearch(query: string): Promise<GeoPlace[]> {
  await respectPhotonRate()
  const url = `${PHOTON}/api/?limit=8&q=${encodeURIComponent(query)}`
  const res = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(12_000) })
  if (!res.ok) throw new Error(`Photon ${res.status}`)
  const data = (await res.json()) as { features?: PhotonFeature[] }
  return (data.features ?? [])
    .filter((f) => f.geometry?.coordinates?.length === 2)
    .map((f) => {
      const [lon, lat] = f.geometry!.coordinates!
      const p = f.properties ?? {}
      const parts = [p.name, p.street, p.housenumber, p.district, p.city, p.state, p.country].filter(Boolean)
      return {
        displayName: parts.join(' ') || `${lat.toFixed(5)}, ${lon.toFixed(5)}`,
        lat,
        lon,
        type: p.osm_value || p.type,
      }
    })
}

export async function searchPlaces(query: string): Promise<{ places: GeoPlace[]; provider: string }> {
  const key = query.trim().toLowerCase()
  if (key.length < 2) return { places: [], provider: 'none' }
  const cached = searchCache.get(key)
  if (cached && Date.now() - cached.at < CACHE_TTL) return { places: cached.places, provider: 'cache' }

  // 默认走 Photon（无需 key、中文也能用），失败再退 Nominatim
  try {
    const places = await photonSearch(query)
    if (places.length > 0) {
      searchCache.set(key, { at: Date.now(), places })
      return { places, provider: 'photon' }
    }
  } catch {
    // 继续走 Nominatim
  }
  const places = await nominatimSearch(query)
  searchCache.set(key, { at: Date.now(), places })
  return { places, provider: 'nominatim' }
}

export async function reverseAddress(lat: number, lon: number): Promise<string | null> {
  const key = `${lat.toFixed(5)},${lon.toFixed(5)}`
  const cached = reverseCache.get(key)
  if (cached && Date.now() - cached.at < CACHE_TTL) return cached.address

  // 逆地理优先 Nominatim（中文地址更细），失败再退 Photon
  try {
    await respectNominatimRate()
    const url = `${NOMINATIM}/reverse?format=jsonv2&accept-language=zh-CN&zoom=18&lat=${lat}&lon=${lon}`
    const res = await fetch(url, {
      headers: { 'user-agent': UA, accept: 'application/json' },
      signal: AbortSignal.timeout(12_000),
    })
    if (res.ok) {
      const data = (await res.json()) as { display_name?: string }
      if (data.display_name) {
        reverseCache.set(key, { at: Date.now(), address: data.display_name })
        return data.display_name
      }
    }
  } catch {
    // 继续走 Photon
  }

  try {
    await respectPhotonRate()
    const url = `${PHOTON}/reverse?limit=1&lat=${lat}&lon=${lon}`
    const res = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(12_000) })
    if (res.ok) {
      const data = (await res.json()) as { features?: PhotonFeature[] }
      const p = data.features?.[0]?.properties
      if (p) {
        const address = [p.name, p.street, p.district, p.city, p.state, p.country].filter(Boolean).join(' ')
        if (address) {
          reverseCache.set(key, { at: Date.now(), address })
          return address
        }
      }
    }
  } catch {
    // 两个服务都挂了就只能返回空
  }
  return null
}
