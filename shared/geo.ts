import type { CoordSystem } from './types'

const PI = Math.PI
const AXIS = 6378245.0
const EE = 0.00669342162296594323
const X_PI = (PI * 3000.0) / 180.0

function outOfChina(lng: number, lat: number): boolean {
  return lng < 72.004 || lng > 137.8347 || lat < 0.8293 || lat > 55.8271
}

function transformLat(lng: number, lat: number): number {
  let ret =
    -100.0 + 2.0 * lng + 3.0 * lat + 0.2 * lat * lat + 0.1 * lng * lat + 0.2 * Math.sqrt(Math.abs(lng))
  ret += ((20.0 * Math.sin(6.0 * lng * PI) + 20.0 * Math.sin(2.0 * lng * PI)) * 2.0) / 3.0
  ret += ((20.0 * Math.sin(lat * PI) + 40.0 * Math.sin((lat / 3.0) * PI)) * 2.0) / 3.0
  ret += ((160.0 * Math.sin((lat / 12.0) * PI) + 320 * Math.sin((lat * PI) / 30.0)) * 2.0) / 3.0
  return ret
}

function transformLng(lng: number, lat: number): number {
  let ret = 300.0 + lng + 2.0 * lat + 0.1 * lng * lng + 0.1 * lng * lat + 0.1 * Math.sqrt(Math.abs(lng))
  ret += ((20.0 * Math.sin(6.0 * lng * PI) + 20.0 * Math.sin(2.0 * lng * PI)) * 2.0) / 3.0
  ret += ((20.0 * Math.sin(lng * PI) + 40.0 * Math.sin((lng / 3.0) * PI)) * 2.0) / 3.0
  ret += ((150.0 * Math.sin((lng / 12.0) * PI) + 300.0 * Math.sin((lng / 30.0) * PI)) * 2.0) / 3.0
  return ret
}

export function wgs84ToGcj02(lng: number, lat: number): [number, number] {
  if (outOfChina(lng, lat)) return [lng, lat]
  let dLat = transformLat(lng - 105.0, lat - 35.0)
  let dLng = transformLng(lng - 105.0, lat - 35.0)
  const radLat = (lat / 180.0) * PI
  let magic = Math.sin(radLat)
  magic = 1 - EE * magic * magic
  const sqrtMagic = Math.sqrt(magic)
  dLat = (dLat * 180.0) / (((AXIS * (1 - EE)) / (magic * sqrtMagic)) * PI)
  dLng = (dLng * 180.0) / ((AXIS / sqrtMagic) * Math.cos(radLat) * PI)
  return [lng + dLng, lat + dLat]
}

export function gcj02ToWgs84(lng: number, lat: number): [number, number] {
  const [gLng, gLat] = wgs84ToGcj02(lng, lat)
  return [lng * 2 - gLng, lat * 2 - gLat]
}

export function gcj02ToBd09(lng: number, lat: number): [number, number] {
  const z = Math.sqrt(lng * lng + lat * lat) + 0.00002 * Math.sin(lat * X_PI)
  const theta = Math.atan2(lat, lng) + 0.000003 * Math.cos(lng * X_PI)
  return [z * Math.cos(theta) + 0.0065, z * Math.sin(theta) + 0.006]
}

export function bd09ToGcj02(lng: number, lat: number): [number, number] {
  const x = lng - 0.0065
  const y = lat - 0.006
  const z = Math.sqrt(x * x + y * y) - 0.00002 * Math.sin(y * X_PI)
  const theta = Math.atan2(y, x) - 0.000003 * Math.cos(x * X_PI)
  return [z * Math.cos(theta), z * Math.sin(theta)]
}

export function wgs84ToBd09(lng: number, lat: number): [number, number] {
  const [gLng, gLat] = wgs84ToGcj02(lng, lat)
  return gcj02ToBd09(gLng, gLat)
}

export function bd09ToWgs84(lng: number, lat: number): [number, number] {
  const [gLng, gLat] = bd09ToGcj02(lng, lat)
  return gcj02ToWgs84(gLng, gLat)
}

export function convertCoord(lng: number, lat: number, from: CoordSystem, to: CoordSystem): [number, number] {
  if (from === to) return [lng, lat]
  if (from === 'wgs84' && to === 'gcj02') return wgs84ToGcj02(lng, lat)
  if (from === 'gcj02' && to === 'wgs84') return gcj02ToWgs84(lng, lat)
  if (from === 'gcj02' && to === 'bd09') return gcj02ToBd09(lng, lat)
  if (from === 'bd09' && to === 'gcj02') return bd09ToGcj02(lng, lat)
  if (from === 'wgs84' && to === 'bd09') return wgs84ToBd09(lng, lat)
  if (from === 'bd09' && to === 'wgs84') return bd09ToWgs84(lng, lat)
  return [lng, lat]
}

/** 两点间球面距离，单位米 */
export function haversineMeters(aLng: number, aLat: number, bLng: number, bLat: number): number {
  const R = 6371008.8
  const dLat = ((bLat - aLat) * PI) / 180
  const dLng = ((bLng - aLng) * PI) / 180
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((aLat * PI) / 180) * Math.cos((bLat * PI) / 180) * Math.sin(dLng / 2) ** 2
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)))
}

export function parseLngLat(value: string | undefined | null): [number, number] | null {
  if (!value) return null
  const parts = String(value).split(',').map((s) => parseFloat(s.trim()))
  const lng = parts[0]
  const lat = parts[1]
  if (lng === undefined || lat === undefined) return null
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null
  return [lng, lat]
}

export function formatCoord(lng: number, lat: number, digits = 6): string {
  return `${lng.toFixed(digits)},${lat.toFixed(digits)}`
}

export const COORD_LABEL: Record<CoordSystem, string> = {
  wgs84: 'WGS-84（GPS / OpenStreetMap）',
  gcj02: 'GCJ-02（高德 / 腾讯）',
  bd09: 'BD-09（百度，签到页默认）',
}
