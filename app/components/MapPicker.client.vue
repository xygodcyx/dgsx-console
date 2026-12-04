<script setup lang="ts">
import { gcj02ToWgs84, wgs84ToGcj02 } from '../../shared/geo'

const props = defineProps<{
  lng: number
  lat: number
  workLng?: number | null
  workLat?: number | null
  allowOffset?: number | null
  showLocate?: boolean
  locating?: boolean
}>()

const emit = defineEmits<{
  (e: 'update', point: { lng: number; lat: number }): void
  (e: 'locate'): void
}>()

const container = ref<HTMLDivElement | null>(null)
const layer = ref<'road' | 'satellite'>('road')

let map: import('leaflet').Map | null = null
let marker: import('leaflet').Marker | null = null
let workMarker: import('leaflet').Marker | null = null
let workCircle: import('leaflet').Circle | null = null
let tileLayer: import('leaflet').TileLayer | null = null
let L: typeof import('leaflet') | null = null
let resizeObserver: ResizeObserver | null = null

const POI_ICON_HTML = '<div class="poi-pin"></div>'
const WORK_ICON_HTML = '<div class="work-pin"></div>'

const hasWorkPoint = computed(() => props.workLng != null && props.workLat != null)

/**
 * 高德瓦片是 GCJ-02 坐标系，而我们的数据统一用 WGS-84。
 * 显示时 WGS-84 → GCJ-02，点选/拖拽时 GCJ-02 → WGS-84，保证底图与标记对得上。
 */
function toMapLngLat(lng: number, lat: number): [number, number] {
  const [gLng, gLat] = wgs84ToGcj02(lng, lat)
  return [gLat, gLng]
}

function toWgsLatLng(latlng: { lng: number; lat: number }): { lng: number; lat: number } {
  const [lng, lat] = gcj02ToWgs84(latlng.lng, latlng.lat)
  return { lng, lat }
}

const TILES = {
  road: 'https://webrd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}',
  satellite: 'https://webst0{s}.is.autonavi.com/appmaptile?style=6&x={x}&y={y}&z={z}',
}

function icon(html: string, size: number) {
  return L!.divIcon({ className: '', html, iconSize: [size, size], iconAnchor: [size / 2, size / 2] })
}

function applyLayer() {
  if (!map || !L) return
  tileLayer?.remove()
  tileLayer = L.tileLayer(TILES[layer.value], {
    subdomains: ['1', '2', '3', '4'],
    minZoom: 3,
    maxZoom: 18,
    attribution: '© 高德地图',
  }).addTo(map)
}

function syncWorkOverlay() {
  if (!map || !L) return
  if (props.workLng == null || props.workLat == null) {
    workMarker?.remove()
    workMarker = null
    workCircle?.remove()
    workCircle = null
    return
  }
  const [wLat, wLng] = toMapLngLat(props.workLng, props.workLat)
  if (workMarker) workMarker.setLatLng([wLat, wLng])
  else workMarker = L.marker([wLat, wLng], { icon: icon(WORK_ICON_HTML, 14), interactive: false }).addTo(map)

  const radius = Number(props.allowOffset)
  if (Number.isFinite(radius) && radius > 0) {
    if (workCircle) {
      workCircle.setLatLng([wLat, wLng])
      workCircle.setRadius(radius)
    } else {
      workCircle = L.circle([wLat, wLng], {
        radius,
        color: '#2563eb',
        weight: 1.5,
        opacity: 0.55,
        dashArray: '5 5',
        fillColor: '#2563eb',
        fillOpacity: 0.08,
        interactive: false,
      }).addTo(map)
    }
  } else {
    workCircle?.remove()
    workCircle = null
  }
}

function switchLayer(next: 'road' | 'satellite') {
  if (layer.value === next) return
  layer.value = next
  applyLayer()
}

function panToWork() {
  if (!map || props.workLng == null || props.workLat == null) return
  const [wLat, wLng] = toMapLngLat(props.workLng, props.workLat)
  map.panTo([wLat, wLng], { animate: true, duration: 0.3 })
}

onMounted(async () => {
  L = (await import('leaflet')).default
  await import('leaflet/dist/leaflet.css')
  if (!container.value) return

  const [startLat, startLng] = toMapLngLat(props.lng, props.lat)
  map = L.map(container.value, {
    zoomControl: true,
    attributionControl: false,
    minZoom: 3,
    maxZoom: 18,
  }).setView([startLat, startLng], 16)

  applyLayer()

  marker = L.marker([startLat, startLng], {
    draggable: true,
    icon: icon(POI_ICON_HTML, 20),
  }).addTo(map)

  syncWorkOverlay()

  map.on('click', (e) => emit('update', toWgsLatLng(e.latlng)))
  marker.on('dragend', () => {
    const p = marker!.getLatLng()
    emit('update', toWgsLatLng(p))
  })

  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => {
      if (container.value && container.value.offsetWidth > 0 && container.value.offsetHeight > 0) {
        map?.invalidateSize({ animate: false })
      }
    })
    resizeObserver.observe(container.value)
  }

  requestAnimationFrame(() => map?.invalidateSize())
})

watch(
  () => [props.lng, props.lat],
  ([lng, lat]) => {
    if (!map || !marker || lng == null || lat == null) return
    const [mLat, mLng] = toMapLngLat(lng, lat)
    const current = marker.getLatLng()
    if (Math.abs(current.lat - mLat) < 1e-7 && Math.abs(current.lng - mLng) < 1e-7) return
    marker.setLatLng([mLat, mLng])
    map.panTo([mLat, mLng], { animate: true, duration: 0.25 })
  },
)

watch(
  () => [props.workLng, props.workLat, props.allowOffset],
  () => syncWorkOverlay(),
)

onBeforeUnmount(() => {
  resizeObserver?.disconnect()
  resizeObserver = null
  map?.remove()
  map = null
  marker = null
  workMarker = null
  workCircle = null
  tileLayer = null
})
</script>

<template>
  <div class="map-wrap">
    <div ref="container" class="map-shell" />

    <div class="map-toolbar" role="group" aria-label="地图底图切换">
      <button type="button" :class="{ active: layer === 'road' }" @click.stop="switchLayer('road')">标准</button>
      <button type="button" :class="{ active: layer === 'satellite' }" @click.stop="switchLayer('satellite')">卫星</button>
    </div>

    <div v-if="showLocate || hasWorkPoint" class="map-float-actions">
      <button
        v-if="showLocate"
        type="button"
        class="map-fab"
        :disabled="locating"
        title="获取当前位置"
        @click.stop="emit('locate')"
      >
        <span v-if="locating" class="spinner" />
        <svg v-else class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="12" cy="12" r="3" />
          <path d="M12 2v4M12 18v4M2 12h4M18 12h4" />
        </svg>
        <span>{{ locating ? '定位中' : '定位' }}</span>
      </button>
      <button v-if="hasWorkPoint" type="button" class="map-fab" title="回到岗位位置" @click.stop="panToWork">
        <svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z" />
          <circle cx="12" cy="10" r="3" />
        </svg>
        <span>岗位</span>
      </button>
    </div>

    <div class="map-legend">
      <span class="map-legend-item">
        <span class="dot" style="background: var(--accent)" />
        <span>当前选点</span>
      </span>
      <span v-if="hasWorkPoint" class="map-legend-item">
        <span class="dot" style="background: var(--blue)" />
        <span>岗位<template v-if="allowOffset"> · 半径 {{ allowOffset }}m</template></span>
      </span>
    </div>

    <div class="map-note">高德地图 · 点击或拖拽选点</div>
  </div>
</template>
