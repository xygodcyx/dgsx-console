<script setup lang="ts">
import type {
  AutoSignState,
  ClockinFields,
  ClockinMenu,
  CoordSystem,
  DgsxState,
  GeoPlace,
  MeResponse,
  SavedAccountSummary,
} from '../../shared/types'
import { convertCoord, bd09ToWgs84, formatCoord, haversineMeters, parseLngLat } from '../../shared/geo'

useHead({ title: '签到工作台 · 实习签到控制台' })

const me = ref<MeResponse>({ authenticated: false })
const loading = ref(true)
const error = ref('')
const tip = ref('')
const mobileTab = ref<'checkin' | 'automation'>('checkin')
const confirmOpen = ref(false)
const accountModalOpen = ref(false)
const savedAccounts = ref<SavedAccountSummary[]>([])
const accountSwitchingKey = ref('')
const accountRemovingKey = ref('')
const aliasEditingKey = ref('')
const aliasDraft = ref('')
const aliasSaving = ref(false)

let toastTimer: ReturnType<typeof setTimeout> | null = null

function showTip(msg: string) {
  tip.value = msg
  if (toastTimer) clearTimeout(toastTimer)
  if (msg) {
    toastTimer = setTimeout(() => {
      tip.value = ''
      toastTimer = null
    }, 4200)
  }
}

function switchMobileTab(next: 'checkin' | 'automation') {
  mobileTab.value = next
  if (typeof window !== 'undefined') {
    window.scrollTo({ top: 0, behavior: 'auto' })
  }
}

const menus = ref<ClockinMenu[]>([])
const activePcid = ref('')
const fields = ref<ClockinFields | null>(null)
const workPoint = ref<[number, number] | null>(null)

const chosen = reactive({ lng: 0, lat: 0 })
const coordSystem = ref<CoordSystem>('wgs84')
const coordInput = reactive({ lng: '', lat: '' })
const address = ref('')
const shouldSignAddress = ref('')
const addressAuto = ref(true)
const locating = ref(false)
// offset 是否需要伪造：默认在「允许误差 - 1」内随机一个，避免提交真实大距离
const useRandomOffset = ref(true)
const remark = ref('')
const type = ref<0 | 1>(0)

const searchQuery = ref('')
const searchResults = ref<GeoPlace[]>([])
const searchProvider = ref('')
const searching = ref(false)

// 「编辑岗位地址」弹窗状态
const editing = ref(false)
const editAddress = ref('')
const editName = ref('')
const editNameTouched = ref(false)
const editQuery = ref('')
const editResults = ref<GeoPlace[]>([])
const editSearching = ref(false)
const editProvider = ref('')
const editPoint = ref<[number, number] | null>(null)

const tasksLoading = ref(false)
const previewLoading = ref(false)
const submitLoading = ref(false)
const enterLoading = ref(false)
const entryUrl = ref('')

const preview = ref<{ payload?: Record<string, unknown>; warning?: string; offset?: number } | null>(null)
const result = ref<{
  ok: boolean
  message: string
  raw?: string
  payload?: Record<string, unknown>
  warning?: string
  mail?: { sent: boolean; skipped?: boolean; error?: string }
} | null>(null)

// 按用户记住的编辑状态（登录后在服务端按 uid 隔离）
interface RememberedRestore {
  pcid?: string
  address: string
  lng?: number
  lat?: number
  system: CoordSystem
  type: number
  remark: string
  shouldSignAddress: string
  useRandomOffset: boolean
}
const settingsLoaded = ref(false)
const pendingRestore = ref<RememberedRestore | null>(null)
const suppressSave = ref(false)
const autoSign = ref<AutoSignState | null>(null)
const nextRun = ref<string | null>(null)
const autoSaving = ref(false)
let settingsTimer: ReturnType<typeof setTimeout> | null = null

// 邮件通知：发件 SMTP 统一在服务端 .env 中配置，用户只需填写接收邮箱与开关
interface PublicMail {
  enabled: boolean
  to: string
  smtpConfigured: boolean
  passSet: boolean
}
const mail = ref<PublicMail>({
  enabled: true,
  to: '',
  smtpConfigured: false,
  passSet: false,
})
const mailSaving = ref(false)
const mailTesting = ref(false)
const mailMessage = ref('')
const mailOk = ref(false)

const workWgs = computed(() => {
  if (!workPoint.value) return null
  const [lng, lat] = bd09ToWgs84(workPoint.value[0], workPoint.value[1])
  return { lng, lat }
})

const bd09Point = computed(() => convertCoord(chosen.lng, chosen.lat, 'wgs84', 'bd09'))

const distance = computed(() => {
  if (!workPoint.value) return null
  return Math.round(haversineMeters(workPoint.value[0], workPoint.value[1], bd09Point.value[0], bd09Point.value[1]))
})

const allowOffset = computed(() => Number(fields.value?.allowOffset || 2000))
const randomOffsetLimit = computed(() => Math.max(1, Math.min(allowOffset.value - 1, 1999)))
const overOffset = computed(() => distance.value != null && distance.value > allowOffset.value)

const currentAccount = computed(() => savedAccounts.value.find((a) => a.isCurrent) ?? null)
const userDisplayName = computed(
  () => currentAccount.value?.alias || me.value.user?.realname || me.value.user?.uname || '已登录',
)
const userInitial = computed(() => userDisplayName.value.slice(0, 1).toUpperCase())

const mailStatusText = computed(() => {
  if (!mail.value.smtpConfigured) return '未配 .env'
  if (!mail.value.enabled) return '已关闭'
  if (!mail.value.to.trim()) return '待填邮箱'
  return '已就绪'
})

const mailBadgeClass = computed(() => {
  if (!mail.value.smtpConfigured || !mail.value.to.trim()) return 'badge badge-warn'
  if (!mail.value.enabled) return 'badge'
  return 'badge badge-ok'
})

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    if (confirmOpen.value) confirmOpen.value = false
    else if (accountModalOpen.value) accountModalOpen.value = false
    else if (editing.value) editing.value = false
  }
}

async function loadSavedAccounts() {
  try {
    const res = await $fetch<{ ok: boolean; accounts?: SavedAccountSummary[] }>('/api/accounts')
    if (res.ok) savedAccounts.value = res.accounts ?? []
  } catch {
    // 忽略账号列表加载失败
  }
}

function openAccountModal() {
  aliasEditingKey.value = ''
  aliasDraft.value = ''
  accountModalOpen.value = true
  void loadSavedAccounts()
}

function accountTitle(acc: SavedAccountSummary): string {
  return acc.alias || acc.realname || acc.uname || `UID ${acc.uid}`
}

function startEditAlias(acc: SavedAccountSummary) {
  aliasEditingKey.value = acc.key
  aliasDraft.value = acc.alias ?? ''
}

async function saveAlias(acc: SavedAccountSummary) {
  if (aliasSaving.value) return
  aliasSaving.value = true
  try {
    const res = await $fetch<{ ok: boolean; alias?: string; message?: string }>('/api/accounts/alias', {
      method: 'POST',
      body: { key: acc.key, alias: aliasDraft.value },
    })
    if (!res.ok) {
      error.value = res.message ?? '保存备注失败'
      return
    }
    aliasEditingKey.value = ''
    await loadSavedAccounts()
    showTip(res.alias ? `备注已更新为「${res.alias}」` : '已清除账号备注')
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    aliasSaving.value = false
  }
}

async function switchAccount(acc: SavedAccountSummary) {
  if (acc.isCurrent) {
    accountModalOpen.value = false
    return
  }
  if (accountSwitchingKey.value) return
  accountSwitchingKey.value = acc.key
  error.value = ''
  if (settingsTimer) {
    clearTimeout(settingsTimer)
    settingsTimer = null
  }
  suppressSave.value = true
  settingsLoaded.value = false
  try {
    const res = await $fetch<{ ok: boolean; me?: MeResponse; message?: string }>('/api/accounts/switch', {
      method: 'POST',
      body: { key: acc.key },
    })
    if (!res.ok || !res.me?.authenticated) {
      error.value = res.message ?? '切换账号失败'
      return
    }

    // 重置上一账号的界面状态，避免串号或触发旧值自动保存
    menus.value = []
    activePcid.value = ''
    fields.value = null
    workPoint.value = null
    address.value = ''
    shouldSignAddress.value = ''
    remark.value = ''
    preview.value = null
    result.value = null
    mailMessage.value = ''
    pendingRestore.value = null
    autoSign.value = null
    nextRun.value = null

    me.value = res.me
    accountModalOpen.value = false
    loading.value = true
    await Promise.all([loadSavedAccounts(), loadSettings()])
    if (me.value.dgsx?.entered) {
      await loadTasks()
    }
    showTip(`已切换至账号：${accountTitle(acc)}`)
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    loading.value = false
    suppressSave.value = false
    accountSwitchingKey.value = ''
  }
}

async function removeAccount(acc: SavedAccountSummary) {
  if (accountRemovingKey.value) return
  accountRemovingKey.value = acc.key
  error.value = ''
  try {
    const res = await $fetch<{ ok: boolean; clearedCurrent?: boolean; message?: string }>('/api/accounts/remove', {
      method: 'POST',
      body: { key: acc.key },
    })
    if (!res.ok) {
      error.value = res.message ?? '移除会话失败'
      return
    }
    await loadSavedAccounts()
    if (res.clearedCurrent) {
      const next = savedAccounts.value[0]
      if (next) {
        await switchAccount(next)
      } else {
        accountModalOpen.value = false
        await navigateTo('/login')
      }
      return
    }
    showTip(`已移除 ${accountTitle(acc)} 的服务端会话`)
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    accountRemovingKey.value = ''
  }
}

async function addNewAccount() {
  accountModalOpen.value = false
  await navigateTo('/login?add=1')
}

onMounted(async () => {
  window.addEventListener('keydown', onKeydown)
  try {
    const res = await $fetch<MeResponse>('/api/me')
    me.value = res
    if (!res.authenticated) {
      await navigateTo('/login')
      return
    }
    await Promise.all([loadSavedAccounts(), loadSettings()])
    if (res.dgsx?.entered) {
      await loadTasks()
    }
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    loading.value = false
  }
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  if (toastTimer) clearTimeout(toastTimer)
  if (settingsTimer) clearTimeout(settingsTimer)
})

async function loadTasks() {
  tasksLoading.value = true
  error.value = ''
  try {
    const res = await $fetch<{
      ok: boolean
      menus?: ClockinMenu[]
      dgsx?: DgsxState
      message?: string
      code?: string
    }>('/api/clockin/tasks')
    if (res.dgsx) me.value = { ...me.value, dgsx: res.dgsx }
    if (!res.ok) {
      if (res.code === 'AUTH') {
        await navigateTo('/login')
        return
      }
      error.value = res.message ?? '读取签到任务失败'
      return
    }
    menus.value = res.menus ?? []
    if (!menus.value.length) {
      showTip('没有读到签到任务，可能这个实习计划还没有配置签到。')
      return
    }
    const remembered = pendingRestore.value?.pcid
    const exists = menus.value.some((m) => m.pcid === activePcid.value)
    const rememberedExists = Boolean(remembered && menus.value.some((m) => m.pcid === remembered))
    await selectMenu(rememberedExists ? (remembered as string) : exists ? activePcid.value : menus.value[0]!.pcid)
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    tasksLoading.value = false
  }
}

async function selectMenu(pcid: string) {
  activePcid.value = pcid
  previewLoading.value = true
  result.value = null
  error.value = ''
  try {
    const res = await $fetch<{
      ok: boolean
      fields?: ClockinFields
      workPoint?: [number, number] | null
      message?: string
      code?: string
    }>('/api/clockin/preview', { query: { pcid } })
    if (!res.ok || !res.fields) {
      error.value = res.message ?? '读取签到页失败'
      return
    }
    const f = res.fields
    fields.value = f
    workPoint.value = res.workPoint ?? parseLngLat(f.workLocation) ?? parseLngLat(f.location) ?? null
    type.value = f.statusName === '下班' ? 1 : 0
    remark.value = ''
    withSuppressSave(() => {
      address.value = ''
      shouldSignAddress.value = ''
      editing.value = false
      applyRemembered(pcid)
    })
    settingsLoaded.value = true
    const [baseLng, baseLat] = workPoint.value
      ? bd09ToWgs84(workPoint.value[0], workPoint.value[1])
      : [116.397, 39.908]
    setPoint(baseLng, baseLat)
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    previewLoading.value = false
  }
}

function withSuppressSave(fn: () => void) {
  suppressSave.value = true
  try {
    fn()
  } finally {
    setTimeout(() => {
      suppressSave.value = false
    }, 120)
  }
}

function setPoint(lng: number, lat: number, options: { fillAddress?: boolean; addressValue?: string } = {}) {
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return
  chosen.lng = lng
  chosen.lat = lat
  coordSystem.value = 'wgs84'
  coordInput.lng = lng.toFixed(6)
  coordInput.lat = lat.toFixed(6)
  if (options.fillAddress && options.addressValue) {
    address.value = options.addressValue
    addressAuto.value = true
  }
}

async function onMapUpdate(point: { lng: number; lat: number }) {
  setPoint(point.lng, point.lat)
  try {
    const res = await $fetch<{ ok: boolean; address?: string | null }>('/api/geo/reverse', {
      query: { lat: point.lat.toFixed(6), lon: point.lng.toFixed(6) },
    })
    if (res.ok && res.address && addressAuto.value) {
      address.value = res.address
    }
  } catch {
    // 逆地理失败不影响选点
  }
}

function applyCoordinates() {
  const lng = Number(coordInput.lng)
  const lat = Number(coordInput.lat)
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) {
    error.value = '经纬度需要是数字'
    return
  }
  if (Math.abs(lng) > 180 || Math.abs(lat) > 90) {
    error.value = '经纬度超出范围'
    return
  }
  const [wgsLng, wgsLat] = convertCoord(lng, lat, coordSystem.value, 'wgs84')
  chosen.lng = wgsLng
  chosen.lat = wgsLat
  showTip(`已应用坐标：${wgsLng.toFixed(6)}, ${wgsLat.toFixed(6)}`)
  void (async () => {
    try {
      const res = await $fetch<{ ok: boolean; address?: string | null }>('/api/geo/reverse', {
        query: { lat: wgsLat.toFixed(6), lon: wgsLng.toFixed(6) },
      })
      if (res.ok && res.address && addressAuto.value) address.value = res.address
    } catch {
      // 忽略
    }
  })()
}

function onAddressInput() {
  addressAuto.value = false
}

/** 浏览器定位 → WGS-84 坐标；成功后再逆地理补地址 */
function locateMe() {
  if (locating.value) return
  if (typeof navigator === 'undefined' || !navigator.geolocation) {
    error.value = '当前浏览器不支持定位（需要 HTTPS 或 localhost）'
    return
  }
  locating.value = true
  error.value = ''
  navigator.geolocation.getCurrentPosition(
    async (position) => {
      const lng = Number(position.coords.longitude.toFixed(6))
      const lat = Number(position.coords.latitude.toFixed(6))
      const accuracy = Math.round(position.coords.accuracy || 0)
      setPoint(lng, lat)
      showTip(`已获取定位：${lng}, ${lat}（精度约 ${accuracy} 米）`)
      try {
        const res = await $fetch<{ ok: boolean; address?: string | null }>('/api/geo/reverse', {
          query: { lat: lat.toFixed(6), lon: lng.toFixed(6) },
        })
        if (res.ok && res.address && addressAuto.value) {
          address.value = res.address
          if (!shouldSignAddress.value.trim()) shouldSignAddress.value = res.address
          showTip(`已定位并反查地址：${res.address}`)
        }
      } catch {
        // 逆地理失败不影响坐标
      } finally {
        locating.value = false
      }
    },
    (err) => {
      locating.value = false
      const reason =
        err.code === err.PERMISSION_DENIED
          ? '定位权限被拒绝，请在浏览器地址栏左侧允许定位'
          : err.code === err.POSITION_UNAVAILABLE
            ? '系统定位服务不可用'
            : err.code === err.TIMEOUT
              ? '定位超时，可以重试'
              : err.message
      error.value = `定位失败：${reason}`
    },
    { enableHighAccuracy: true, timeout: 10_000, maximumAge: 0 },
  )
}

function rollRandomOffset(): number {
  return Math.floor(Math.random() * randomOffsetLimit.value)
}

function formatNextRun(iso?: string | null): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const day = (d: Date) => d.toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' })
  const now = new Date()
  const dayLabel = day(date) === day(now) ? '今天' : day(date) === day(new Date(now.getTime() + 86400000)) ? '明天' : day(date)
  const time = date.toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit' })
  return `${dayLabel} ${time}`
}

const autoStatusText = computed(() => {
  const a = autoSign.value
  if (!a) return '加载中…'
  if (!a.enabled) return '已关闭'
  if (a.paused) return '已暂停'
  if (!a.armed) return '待手动激活'
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' })
  if (a.lastRunDate === today && a.lastResult === 'success') return '今日已完成'
  if (a.lastRunDate === today && a.lastResult === 'error') return '今日失败'
  if (a.lastRunDate === today && a.lastResult === 'skipped') return '今日错过窗口'
  return '已就绪'
})

const autoBadgeClass = computed(() => {
  const a = autoSign.value
  if (!a) return 'badge'
  if (!a.enabled || a.paused) return 'badge badge-warn'
  if (!a.armed) return 'badge badge-blue'
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' })
  if (a.lastRunDate === today && a.lastResult === 'success') return 'badge badge-ok'
  if (a.lastRunDate === today && a.lastResult === 'error') return 'badge badge-danger'
  return 'badge badge-ok'
})

const autoDotColor = computed(() => {
  const a = autoSign.value
  if (!a || !a.enabled || a.paused) return 'var(--warn)'
  if (!a.armed) return 'var(--blue)'
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' })
  if (a.lastRunDate === today && a.lastResult === 'error') return 'var(--danger)'
  return 'var(--ok)'
})

function applyRemembered(pcid: string) {
  const r = pendingRestore.value
  if (!r) return
  if (r.pcid && r.pcid !== pcid) return
  if (r.type === 0 || r.type === 1) type.value = r.type
  remark.value = r.remark ?? ''
  useRandomOffset.value = r.useRandomOffset !== false
  if (Number.isFinite(r.lng) && Number.isFinite(r.lat)) setPoint(r.lng as number, r.lat as number)
  if (r.address) address.value = r.address
  if (r.shouldSignAddress) shouldSignAddress.value = r.shouldSignAddress
  pendingRestore.value = null
}

async function loadSettings(apply = true) {
  try {
    const res = await $fetch<{
      ok: boolean
      settings?: RememberedRestore & Record<string, unknown>
      autoSign?: AutoSignState
      mail?: PublicMail
      nextRunAt?: string | null
    }>('/api/settings')
    if (!res.ok) return
    autoSign.value = res.autoSign ?? null
    nextRun.value = res.nextRunAt ?? null
    if (res.mail) mail.value = { ...mail.value, ...res.mail }
    if (apply && res.settings) {
      pendingRestore.value = {
        pcid: res.settings.pcid || '',
        address: res.settings.address || '',
        lng: Number.isFinite(Number(res.settings.lng)) ? Number(res.settings.lng) : undefined,
        lat: Number.isFinite(Number(res.settings.lat)) ? Number(res.settings.lat) : undefined,
        system: (res.settings.system as CoordSystem) || 'wgs84',
        type: res.settings.type === 1 ? 1 : 0,
        remark: res.settings.remark || '',
        shouldSignAddress: res.settings.shouldSignAddress || '',
        useRandomOffset: res.settings.useRandomOffset !== false,
      }
    }
  } catch {
    // 设置读取失败不影响主流程
  }
}

async function refreshAutoSign() {
  await loadSettings(false)
}

async function saveSettings(autoPatch?: { enabled?: boolean; paused?: boolean }) {
  if (!settingsLoaded.value) return
  autoSaving.value = true
  try {
    const res = await $fetch<{
      ok: boolean
      settings?: RememberedRestore
      autoSign?: AutoSignState
      mail?: PublicMail
      nextRunAt?: string | null
    }>('/api/settings', {
      method: 'POST',
      body: {
        settings: {
          pcid: activePcid.value,
          address: cleanSingleLine(address.value),
          lng: chosen.lng,
          lat: chosen.lat,
          system: 'wgs84',
          type: type.value,
          remark: remark.value,
          shouldSignAddress: cleanSingleLine(shouldSignAddress.value),
          useRandomOffset: useRandomOffset.value,
        },
        ...(autoPatch ? { autoSign: autoPatch } : {}),
      },
    })
    if (res.ok) {
      autoSign.value = res.autoSign ?? autoSign.value
      nextRun.value = res.nextRunAt ?? null
      if (res.mail) mail.value = { ...mail.value, ...res.mail }
    }
  } catch {
    // 保存失败下次再试
  } finally {
    autoSaving.value = false
  }
}

function scheduleSaveSettings() {
  if (!settingsLoaded.value || suppressSave.value) return
  if (settingsTimer) clearTimeout(settingsTimer)
  settingsTimer = setTimeout(() => {
    settingsTimer = null
    void saveSettings()
  }, 800)
}

async function toggleAuto(kind: 'enabled' | 'paused', value: boolean) {
  if (!autoSign.value) return
  autoSign.value = { ...autoSign.value, [kind]: value }
  await saveSettings({ [kind]: value } as { enabled?: boolean; paused?: boolean })
}

async function saveMail(silent = false): Promise<boolean> {
  mailSaving.value = true
  if (!silent) mailMessage.value = ''
  try {
    const res = await $fetch<{ ok: boolean; message?: string; mail?: PublicMail }>('/api/settings', {
      method: 'POST',
      body: {
        mail: {
          enabled: mail.value.enabled,
          to: mail.value.to.trim(),
        },
      },
    })
    if (res.mail) mail.value = { ...mail.value, ...res.mail }
    mailOk.value = res.ok
    if (!silent || !res.ok) {
      mailMessage.value = res.ok ? '接收邮箱已保存' : res.message || '保存失败'
    }
    return res.ok
  } catch (e) {
    mailOk.value = false
    mailMessage.value = e instanceof Error ? e.message : String(e)
    return false
  } finally {
    mailSaving.value = false
  }
}

async function toggleMailEnabled(enabled: boolean) {
  mail.value.enabled = enabled
  await saveMail(true)
  showTip(enabled ? '已开启签到结果邮件通知' : '已关闭签到结果邮件通知')
}

async function testMail() {
  mailTesting.value = true
  mailMessage.value = ''
  try {
    const saved = await saveMail(true)
    if (!saved) return
    const res = await $fetch<{ ok: boolean; message?: string }>('/api/mail/test', { method: 'POST' })
    mailOk.value = res.ok
    mailMessage.value = res.message || (res.ok ? '测试邮件已发送' : '发送失败')
  } catch (e) {
    mailOk.value = false
    mailMessage.value = e instanceof Error ? e.message : String(e)
  } finally {
    mailTesting.value = false
  }
}

async function generateCompliantPoint() {
  if (!activePcid.value) return
  error.value = ''
  editSearching.value = true
  try {
    const res = await $fetch<{
      ok: boolean
      lng?: number
      lat?: number
      address?: string
      distanceMeters?: number
      message?: string
    }>('/api/clockin/compliant', { method: 'POST', body: { pcid: activePcid.value } })
    if (!res.ok || !Number.isFinite(res.lng) || !Number.isFinite(res.lat)) {
      error.value = res.message ?? '生成合规坐标失败'
      return
    }
    editAddress.value = res.address ?? editAddress.value
    if (!editNameTouched.value) editName.value = editAddress.value
    editPoint.value = [res.lng as number, res.lat as number]
    editQuery.value = editAddress.value
    showTip(`已生成距离岗位 ${res.distanceMeters ?? '?'} 米的合规坐标，点击应用后生效。`)
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    editSearching.value = false
  }
}

function openAddressEditor() {
  editing.value = true
  editAddress.value = address.value
  editName.value = shouldSignAddress.value
  editNameTouched.value = shouldSignAddress.value.trim().length > 0
  editQuery.value = address.value || ''
  editResults.value = []
  editPoint.value = null
}

async function searchForEdit() {
  const q = editQuery.value.trim()
  if (q.length < 2) return
  editSearching.value = true
  error.value = ''
  try {
    const res = await $fetch<{ ok: boolean; places: GeoPlace[]; provider?: string; message?: string }>(
      '/api/geo/search',
      { query: { q } },
    )
    editResults.value = res.places ?? []
    editProvider.value = res.provider ?? ''
    if (!res.places?.length) showTip('没搜到，可以直接手填地址，或回到地图上点选。')
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    editSearching.value = false
  }
}

function pickEditPlace(place: GeoPlace) {
  editAddress.value = place.displayName
  if (!editNameTouched.value) editName.value = place.displayName
  editPoint.value = [place.lon, place.lat]
  editQuery.value = place.displayName
  editResults.value = []
}

function cleanSingleLine(value: string): string {
  return value.replace(/\s*[\r\n]+\s*/g, ' ').trim()
}

function applyAddressEditor() {
  const nextAddress = cleanSingleLine(editAddress.value)
  if (!nextAddress) {
    error.value = '地址不能为空'
    return
  }
  if (editPoint.value) setPoint(editPoint.value[0], editPoint.value[1])
  address.value = nextAddress
  shouldSignAddress.value = cleanSingleLine(editName.value) || nextAddress
  addressAuto.value = false
  editing.value = false
  error.value = ''
  showTip('已应用新的签到地址与坐标')
}

async function search() {
  const q = searchQuery.value.trim()
  if (q.length < 2) return
  searching.value = true
  error.value = ''
  try {
    const res = await $fetch<{ ok: boolean; places: GeoPlace[]; provider?: string; message?: string }>('/api/geo/search', {
      query: { q },
    })
    searchResults.value = res.places ?? []
    searchProvider.value = res.provider ?? ''
    if (!res.places?.length) showTip('没搜到这个地方，可以直接在图上点选或输入经纬度。')
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    searching.value = false
  }
}

function pickPlace(place: GeoPlace) {
  setPoint(place.lon, place.lat, { fillAddress: true, addressValue: place.displayName })
  searchResults.value = []
  searchQuery.value = place.displayName
}

function requestSubmit(dryRun: boolean) {
  if (!fields.value) return
  if (!address.value.trim()) {
    error.value = '请先填写签到地址'
    return
  }
  error.value = ''
  if (dryRun) {
    void executeSubmit(true)
    return
  }
  confirmOpen.value = true
}

async function executeSubmit(dryRun: boolean) {
  if (!fields.value) return
  confirmOpen.value = false
  submitLoading.value = true
  error.value = ''
  result.value = null
  try {
    const res = await $fetch<{
      ok: boolean
      message?: string
      raw?: string
      payload?: Record<string, unknown>
      warning?: string
      dryRun?: boolean
      bd09?: [number, number]
      mail?: { sent: boolean; skipped?: boolean; error?: string }
    }>('/api/clockin/submit', {
      method: 'POST',
      body: {
        pcid: fields.value.pcid,
        address: cleanSingleLine(address.value),
        lng: Number(coordInput.lng),
        lat: Number(coordInput.lat),
        system: coordSystem.value,
        type: type.value,
        statusName: type.value === 1 ? '下班' : '上班',
        remark: remark.value,
        shouldSignAddress: cleanSingleLine(shouldSignAddress.value),
        offset: useRandomOffset.value ? rollRandomOffset() : undefined,
        dryRun,
      },
    })
    if (dryRun) {
      preview.value = { payload: res.payload, warning: res.warning, offset: Number((res.payload as any)?.offset ?? 0) }
      showTip(res.ok ? '预览已生成，核对无误后点击「确认签到」。' : res.message ?? '预览失败')
      if (res.warning) error.value = res.warning
      return
    }
    result.value = {
      ok: res.ok,
      message: res.message ?? (res.ok ? '提交成功' : '提交失败'),
      raw: res.raw,
      payload: res.payload,
      warning: res.warning,
      mail: res.mail,
    }
    preview.value = null
    if (res.ok) {
      await saveSettings()
      await refreshAutoSign()
      showTip('签到请求已提交，请查看下方返回结果。')
      void loadTasks()
    }
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    submitLoading.value = false
  }
}

async function enterDgsx() {
  enterLoading.value = true
  error.value = ''
  try {
    const res = await $fetch<{ ok: boolean; dgsx?: DgsxState; message?: string }>('/api/chaoxing/enter', {
      method: 'POST',
      body: entryUrl.value ? { entryUrl: entryUrl.value.trim() } : {},
    })
    if (res.dgsx) me.value = { ...me.value, dgsx: res.dgsx }
    if (res.ok) {
      showTip('已进入实习系统，正在读取签到任务…')
      await loadTasks()
    } else {
      error.value = res.message ?? '进入实习系统失败'
    }
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    enterLoading.value = false
  }
}

async function logout() {
  await $fetch('/api/auth/logout', { method: 'POST' }).catch(() => {})
  await navigateTo('/login')
}

watch(
  [address, shouldSignAddress, remark, type, useRandomOffset, activePcid, () => chosen.lng, () => chosen.lat],
  () => scheduleSaveSettings(),
)

const coordPlaceholder = computed(() => {
  if (coordSystem.value === 'bd09') return '如 117.977321'
  if (coordSystem.value === 'gcj02') return '如 117.972000'
  return '如 117.965000'
})
</script>

<template>
  <div>
    <!-- Slim Sticky Header -->
    <header class="topbar">
      <div class="topbar-inner">
        <div class="topbar-left">
          <div class="brand">
            <span class="brand-mark">签</span>
            <div class="brand-text">
              <div class="brand-title">实习签到控制台</div>
              <div class="brand-sub">Check-in Console</div>
            </div>
          </div>

          <span v-if="me.dgsx?.entered" class="badge badge-ok desktop-only">
            <span class="dot dot-live" />
            实习系统已接入
          </span>
          <span v-else-if="!loading" class="badge badge-warn desktop-only">
            <span class="dot" />
            未接入实习系统
          </span>
        </div>

        <div class="topbar-right">
          <button
            v-if="me.user"
            type="button"
            class="user-pill user-pill-btn desktop-only"
            title="点击切换或管理多账号"
            @click="openAccountModal"
          >
            <img v-if="me.user.photoUrl" :src="me.user.photoUrl" alt="" class="user-avatar" />
            <span v-else class="user-avatar-fallback">{{ userInitial }}</span>
            <span class="truncate">{{ userDisplayName }}</span>
            <span v-if="savedAccounts.length > 1" class="user-pill-count tnum">{{ savedAccounts.length }}</span>
            <svg class="icon icon-sm muted" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink: 0">
              <path d="m6 9 6 6 6-6" />
            </svg>
          </button>

          <button
            v-if="me.user"
            type="button"
            class="icon-btn mobile-only"
            title="切换账号"
            aria-label="切换账号"
            @click="openAccountModal"
          >
            <img v-if="me.user.photoUrl" :src="me.user.photoUrl" alt="" class="user-avatar" />
            <span v-else class="user-avatar-fallback">{{ userInitial }}</span>
          </button>

          <button
            type="button"
            class="btn btn-sm btn-ghost desktop-only"
            :disabled="tasksLoading"
            @click="loadTasks"
          >
            <span v-if="tasksLoading" class="spinner" />
            <svg v-else class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
              <path d="M3 3v5h5" />
              <path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16" />
              <path d="M16 16h5v5" />
            </svg>
            {{ tasksLoading ? '刷新中…' : '刷新任务' }}
          </button>

          <button
            v-if="me.dgsx?.entered"
            type="button"
            class="icon-btn mobile-only"
            title="刷新签到任务"
            aria-label="刷新签到任务"
            :disabled="tasksLoading"
            @click="loadTasks"
          >
            <span v-if="tasksLoading" class="spinner" />
            <svg v-else class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
              <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
              <path d="M3 3v5h5" />
              <path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16" />
              <path d="M16 16h5v5" />
            </svg>
          </button>

          <ThemeToggle />

          <button type="button" class="btn btn-sm btn-danger desktop-only" @click="logout">退出</button>
        </div>
      </div>
    </header>

    <!-- Main Page -->
    <main class="page" :class="{ 'no-bottom-nav': loading || !me.dgsx?.entered }">
      <div v-if="error" class="banner banner-error" style="margin-bottom: 12px">
        <span class="banner-content">{{ error }}</span>
        <button type="button" class="banner-close" aria-label="关闭错误提示" @click="error = ''">×</button>
      </div>

      <!-- Loading -->
      <div v-if="loading" class="card">
        <div class="card-body row" style="padding: 24px 16px; justify-content: center">
          <span class="spinner" />
          <span class="dim">正在加载账号状态与签到任务…</span>
        </div>
      </div>

      <!-- Onboarding: Connect to dgsx -->
      <section v-else-if="!me.dgsx?.entered" class="onboarding-wrap card card-elevated">
        <div class="card-head">
          <div class="card-title-group">
            <h1 class="card-title">接入实习实训系统</h1>
            <p class="card-desc">学习通已登录，还差一步建立实习应用会话</p>
          </div>
          <span class="badge badge-warn">待接入</span>
        </div>
        <div class="card-body stack">
          <p class="dim" style="font-size: 13px; line-height: 1.6">
            系统将尝试通过学习通应用中心（<code>getAppInfo</code>）自动获取免登入口。如果自动尝试未命中，可以把手机学习通里「实习」应用的入口链接粘贴到下方完成接入。
          </p>

          <button type="button" class="btn btn-primary btn-lg btn-block" :disabled="enterLoading" @click="enterDgsx">
            <span v-if="enterLoading" class="spinner" />
            {{ enterLoading ? '正在自动接入…' : '自动进入实习系统' }}
          </button>

          <div class="divider" />

          <div class="stack-sm">
            <div class="field">
              <label for="entry">手动入口链接（可选）</label>
              <input
                id="entry"
                v-model="entryUrl"
                class="input mono"
                placeholder="https://uc.chaoxing.com/mobile/openApp?code=..."
              />
            </div>
            <button type="button" class="btn" :disabled="enterLoading || !entryUrl.trim()" @click="enterDgsx">
              用这个链接进入
            </button>
          </div>

          <div v-if="me.dgsx?.attempts?.length" class="stack-sm">
            <div class="field-label">尝试记录</div>
            <div v-for="(attempt, i) in me.dgsx.attempts" :key="i" class="attempt-item">
              <span class="dot" :class="attempt.ok ? 'dot-ok' : 'dot-danger'" style="margin-top: 5px" />
              <div class="grow">
                <div style="font-weight: 600">{{ attempt.name }}</div>
                <div class="muted" style="word-break: break-all">{{ attempt.detail }}</div>
              </div>
            </div>
          </div>

          <div v-if="me.dgsx?.lastError" class="banner banner-warn">
            <span class="banner-content">{{ me.dgsx.lastError }}</span>
          </div>

          <div class="row" style="justify-content: flex-end; gap: 8px">
            <button type="button" class="btn btn-sm" @click="openAccountModal">切换 / 添加账号</button>
            <button type="button" class="btn btn-sm btn-danger" @click="logout">退出当前账号</button>
          </div>
        </div>
      </section>

      <!-- Authenticated Compact Bento Workspace -->
      <div v-else class="dash-root" :data-tab="mobileTab">
        <!-- Mobile-only quick horizontal task bar (shown on Check-in tab) -->
        <div v-if="menus.length" class="mobile-task-bar">
          <button
            v-for="menu in menus"
            :key="menu.pcid"
            type="button"
            class="mobile-task-pill"
            :class="{ active: menu.pcid === activePcid }"
            @click="selectMenu(menu.pcid)"
          >
            <span>{{ menu.title || '每日签到' }}</span>
            <span style="opacity: 0.75; font-size: 11px">#{{ menu.pcid }}</span>
          </button>
        </div>

        <!-- Top Compact Utility Row: Tasks | Auto Sign | Mail Notification (Side by Side!) -->
        <div class="dash-top-row">
          <!-- 1. 签到任务 -->
          <section class="card card-tasks">
            <div class="card-head">
              <h2 class="card-title">
                <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
                  <rect width="8" height="4" x="8" y="2" rx="1" ry="1" />
                  <path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" />
                  <path d="m9 14 2 2 4-4" />
                </svg>
                签到任务
              </h2>
              <span class="badge">{{ menus.length }} 个</span>
            </div>
            <div class="card-body">
              <div v-if="!menus.length" class="muted" style="font-size: 12.5px">暂未读到签到任务</div>
              <div v-else class="task-list scroll-thin">
                <button
                  v-for="menu in menus"
                  :key="menu.pcid"
                  type="button"
                  class="task-item"
                  :class="{ active: menu.pcid === activePcid }"
                  @click="selectMenu(menu.pcid); switchMobileTab('checkin')"
                >
                  <div class="task-item-top">
                    <span class="truncate">{{ menu.title || '每日签到' }}</span>
                    <span class="badge" :class="menu.pcid === activePcid ? 'badge-ok' : ''">#{{ menu.pcid }}</span>
                  </div>
                  <div class="task-item-meta mono">{{ menu.url }}</div>
                </button>
              </div>
              <div v-if="me.dgsx?.strategy" class="inline-note truncate">
                接入：{{ me.dgsx.strategy }}<span v-if="me.dgsx.cxid"> · cxid {{ me.dgsx.cxid }}</span>
              </div>
            </div>
          </section>

          <!-- 2. 自动签到 -->
          <section class="card card-auto">
            <div class="card-head">
              <h2 class="card-title">
                <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
                  <circle cx="12" cy="12" r="10" />
                  <polyline points="12 6 12 12 16 14" />
                </svg>
                自动签到
              </h2>
              <div class="row" style="gap: 8px">
                <span :class="autoBadgeClass">
                  <span class="dot" />
                  {{ autoStatusText }}
                </span>
                <label class="switch" title="开启或关闭自动签到">
                  <input
                    type="checkbox"
                    :checked="autoSign?.enabled ?? false"
                    :disabled="autoSaving || !autoSign"
                    @change="toggleAuto('enabled', ($event.target as HTMLInputElement).checked)"
                  />
                  <span class="switch-track" />
                </label>
              </div>
            </div>

            <div class="card-body">
              <div class="auto-meta-row">
                <div class="row" style="gap: 7px">
                  <span class="auto-time tnum">{{ autoSign?.windowStart ?? '08:30' }}–{{ autoSign?.windowEnd ?? '09:00' }}</span>
                  <span class="inline-note">每日随机（北京时间）</span>
                </div>
                <span v-if="nextRun" class="badge tnum">下次 {{ formatNextRun(nextRun) }}</span>
              </div>

              <div class="inline-note">
                {{ autoSign?.lastMessage || '需手动签到成功一次才会启动，按账号独立调度。' }}
              </div>

              <div class="row" style="justify-content: flex-start">
                <button
                  type="button"
                  class="btn btn-sm"
                  :disabled="!autoSign?.armed || !autoSign?.enabled || autoSaving"
                  @click="toggleAuto('paused', !(autoSign?.paused ?? false))"
                >
                  {{ autoSign?.paused ? '恢复自动签到' : '暂停自动签到' }}
                </button>
              </div>
            </div>
          </section>

          <!-- 3. 邮件通知（放在自动签到旁边，仅需填写接收邮箱） -->
          <section class="card card-mail">
            <div class="card-head">
              <h2 class="card-title">
                <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
                  <rect width="20" height="16" x="2" y="4" rx="2" />
                  <path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7" />
                </svg>
                邮件通知
              </h2>
              <div class="row" style="gap: 8px">
                <span :class="mailBadgeClass">
                  <span class="dot" />
                  {{ mailStatusText }}
                </span>
                <label class="switch" title="开启或关闭签到结果邮件通知">
                  <input
                    type="checkbox"
                    :checked="mail.enabled"
                    :disabled="mailSaving"
                    @change="toggleMailEnabled(($event.target as HTMLInputElement).checked)"
                  />
                  <span class="switch-track" />
                </label>
              </div>
            </div>

            <div class="card-body">
              <div class="mail-inline-form">
                <input
                  id="mail-to"
                  v-model="mail.to"
                  class="input grow"
                  type="email"
                  inputmode="email"
                  placeholder="输入接收签到结果的邮箱"
                  @keyup.enter="saveMail(false)"
                />
                <div class="row mail-btn-group" style="gap: 6px; flex-shrink: 0">
                  <button type="button" class="btn btn-sm btn-primary" :disabled="mailSaving" @click="saveMail(false)">
                    <span v-if="mailSaving" class="spinner" />
                    保存
                  </button>
                  <button
                    type="button"
                    class="btn btn-sm"
                    :disabled="mailTesting || !mail.to.trim()"
                    @click="testMail"
                  >
                    <span v-if="mailTesting" class="spinner" />
                    测试
                  </button>
                </div>
              </div>

              <div v-if="mailMessage" class="banner" :class="mailOk ? 'banner-ok' : 'banner-error'" style="padding: 6px 10px; font-size: 12px">
                <span class="banner-content">{{ mailMessage }}</span>
                <button type="button" class="banner-close" aria-label="关闭" @click="mailMessage = ''">×</button>
              </div>
              <div v-else class="inline-note">
                <template v-if="mail.smtpConfigured">
                  每次手动或自动签到后，发送地址、时间与实际结果到上述邮箱。
                </template>
                <template v-else>
                  发件 SMTP 由服务端 <code>.env</code> 统一配置（当前未检测到发件凭据）。
                </template>
              </div>
            </div>
          </section>
        </div>

        <!-- Mobile-only Account Card (shown in Automation tab) -->
        <section class="card mobile-account-card">
          <div class="card-head">
            <h2 class="card-title">当前账号</h2>
            <span class="badge badge-ok"><span class="dot dot-live" />已接入实习系统</span>
          </div>
          <div class="card-body stack">
            <div v-if="me.user" class="row" style="gap: 10px">
              <img v-if="me.user.photoUrl" :src="me.user.photoUrl" alt="" class="user-avatar" style="width: 34px; height: 34px" />
              <span v-else class="user-avatar-fallback" style="width: 34px; height: 34px; font-size: 13px">{{ userInitial }}</span>
              <div class="grow">
                <div style="font-weight: 650; font-size: 13.5px">{{ userDisplayName }}</div>
                <div class="muted mono" style="font-size: 11.5px">UID {{ me.user.uid }} · FID {{ me.user.fid }}</div>
              </div>
              <div class="row" style="gap: 6px; flex-shrink: 0">
                <button type="button" class="btn btn-sm" @click="openAccountModal">切换</button>
                <button type="button" class="btn btn-sm btn-danger" @click="logout">退出</button>
              </div>
            </div>
          </div>
        </section>

        <!-- Main Check-in Console Card -->
        <section class="card dash-console-wrap">
          <div class="card-head">
            <div class="card-title-group">
              <h1 class="card-title">{{ fields?.pageTitle || '签到控制台' }}</h1>
              <p v-if="fields" class="card-desc" style="word-break: break-word">
                {{ fields.workAddress || fields.redAddressName || '点击地图或搜索地址进行选点' }}
              </p>
            </div>
            <span v-if="previewLoading" class="row muted" style="font-size: 12px; flex-shrink: 0">
              <span class="spinner" /> 读取中…
            </span>
            <span v-else-if="fields?.workStart && fields?.workEnd" class="badge desktop-only tnum">
              {{ fields.workStart.slice(11, 16) || fields.workStart }} ~ {{ fields.workEnd.slice(11, 16) || fields.workEnd }}
            </span>
          </div>

          <div class="card-body stack">
            <div v-if="!fields" class="subcard muted" style="text-align: center; padding: 26px 14px">
              请先选择一个签到任务以加载地图与岗位信息
            </div>

            <template v-else>
              <div class="console-split">
                <!-- Left Pane: Map + Coordinates + Tech Info -->
                <div class="console-map-col">
                  <div class="m-order-1">
                    <ClientOnly>
                      <MapPicker
                        :lng="chosen.lng"
                        :lat="chosen.lat"
                        :work-lng="workWgs?.lng ?? null"
                        :work-lat="workWgs?.lat ?? null"
                        :allow-offset="allowOffset"
                        :show-locate="true"
                        :locating="locating"
                        @update="onMapUpdate"
                        @locate="locateMe"
                      />
                      <template #fallback>
                        <div class="map-shell" style="display: grid; place-items: center">
                          <span class="row muted"><span class="spinner" /> 地图加载中…</span>
                        </div>
                      </template>
                    </ClientOnly>
                  </div>

                  <!-- Coordinates Panel -->
                  <div class="coord-panel m-order-8">
                    <div class="row-between" style="flex-wrap: wrap; gap: 6px">
                      <span class="field-label">坐标精调</span>
                      <span class="badge mono">BD-09 {{ formatCoord(bd09Point[0], bd09Point[1]) }}</span>
                    </div>

                    <div class="coord-grid">
                      <div class="field coord-sys-field">
                        <label for="coord-sys">坐标系</label>
                        <select id="coord-sys" v-model="coordSystem" class="select">
                          <option value="wgs84">WGS-84 (GPS)</option>
                          <option value="gcj02">GCJ-02 (高德)</option>
                          <option value="bd09">BD-09 (百度)</option>
                        </select>
                      </div>
                      <div class="field">
                        <label for="coord-lng">经度</label>
                        <input id="coord-lng" v-model="coordInput.lng" class="input mono" inputmode="decimal" :placeholder="coordPlaceholder" />
                      </div>
                      <div class="field">
                        <label for="coord-lat">纬度</label>
                        <input id="coord-lat" v-model="coordInput.lat" class="input mono" inputmode="decimal" placeholder="如 28.424240" />
                      </div>
                    </div>

                    <div class="coord-actions">
                      <span class="field-hint">定位结果自动反查地址并按账号记住</span>
                      <div class="row coord-actions-btns" style="gap: 6px">
                        <button type="button" class="btn btn-sm" @click="applyCoordinates">应用坐标</button>
                        <button type="button" class="btn btn-sm" :disabled="locating" @click="locateMe">
                          <span v-if="locating" class="spinner" />
                          {{ locating ? '定位中…' : '当前定位' }}
                        </button>
                      </div>
                    </div>
                  </div>

                  <!-- Technical Details Accordion -->
                  <details class="accordion m-order-9">
                    <summary>技术参数（clockinId / 班次 / 岗位坐标）</summary>
                    <div class="accordion-body">
                      <dl class="kv">
                        <dt>clockinId</dt>
                        <dd class="mono">{{ fields.clockinId || '—' }}</dd>
                        <dt>recruitId</dt>
                        <dd class="mono">{{ fields.recruitId || '—' }} · pcmajorid {{ fields.pcmajorid || '—' }}</dd>
                        <dt>签到时间</dt>
                        <dd class="mono">{{ fields.workStart || '—' }} ~ {{ fields.workEnd || '—' }}</dd>
                        <dt>岗位坐标</dt>
                        <dd class="mono">{{ fields.workLocation || '—' }}（BD-09）</dd>
                        <dt v-if="fields.location">页面 location</dt>
                        <dd v-if="fields.location" class="mono">{{ fields.location }}</dd>
                        <dt>提交接口</dt>
                        <dd>{{ fields.isOnTimeSign === '1' ? '准点签到（addclockin2）' : '普通签到（addclockin）' }}</dd>
                      </dl>
                    </div>
                  </details>
                </div>

                <!-- Right Pane: Telemetry + Address Form + Submit -->
                <div class="console-form-col">
                  <!-- Telemetry & Quick Switches -->
                  <div class="telemetry-bar m-order-2">
                    <div class="telemetry-line">
                      <span class="badge" :class="overOffset ? 'badge-danger' : 'badge-ok'">
                        <span class="dot" />
                        距岗位 {{ distance ?? '—' }} 米 / 允许 {{ allowOffset }} 米
                      </span>
                      <div class="segmented" role="group" aria-label="签到班次">
                        <button type="button" :class="{ active: type === 0 }" @click="type = 0">上班</button>
                        <button type="button" :class="{ active: type === 1 }" @click="type = 1">下班</button>
                      </div>
                    </div>

                    <div class="telemetry-line">
                      <label class="switch">
                        <input v-model="useRandomOffset" type="checkbox" />
                        <span class="switch-track" />
                        <span>offset 随机（&lt;{{ randomOffsetLimit }}m）</span>
                      </label>

                      <button type="button" class="btn btn-sm btn-soft" @click="openAddressEditor">
                        <svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                          <path d="M12 20h9" />
                          <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
                        </svg>
                        编辑岗位地址
                      </button>
                    </div>
                  </div>

                  <!-- Address Search -->
                  <div class="field search-box m-order-3">
                    <label for="search-place">地址搜索</label>
                    <div class="search-bar">
                      <input
                        id="search-place"
                        v-model="searchQuery"
                        class="input grow"
                        placeholder="搜索地点名，如 上饶市信州区茅家岭街道"
                        @keyup.enter="search"
                      />
                      <button type="button" class="btn" :disabled="searching" @click="search">
                        <span v-if="searching" class="spinner" />
                        {{ searching ? '搜索中' : '搜索' }}
                      </button>
                    </div>

                    <div v-if="searchResults.length" class="search-results scroll-thin">
                      <button
                        v-for="(place, i) in searchResults"
                        :key="i"
                        type="button"
                        class="search-result-item"
                        @click="pickPlace(place)"
                      >
                        <span class="search-result-name">{{ place.displayName }}</span>
                        <span class="search-result-coord mono">{{ formatCoord(place.lon, place.lat) }}</span>
                      </button>
                      <div class="search-provider">数据源：{{ searchProvider }}</div>
                    </div>
                  </div>

                  <!-- Address -->
                  <div class="field m-order-4">
                    <label for="address">签到地址（address）</label>
                    <textarea
                      id="address"
                      v-model="address"
                      class="textarea textarea-addr"
                      rows="2"
                      placeholder="点击地图、搜索或编辑后填入"
                      @input="onAddressInput"
                      @keydown.enter.prevent
                    />
                  </div>

                  <!-- ShouldSignAddress -->
                  <div class="field m-order-5">
                    <label for="shouldSignAddress">签到点名称（shouldSignAddress）</label>
                    <textarea
                      id="shouldSignAddress"
                      v-model="shouldSignAddress"
                      class="textarea textarea-addr"
                      rows="2"
                      placeholder="默认取岗位地址，可改为实际签到点"
                      @keydown.enter.prevent
                    />
                    <span class="field-hint">仅影响表单 shouldSignAddress，不改动提交经纬度。</span>
                  </div>

                  <!-- Remark -->
                  <div class="field m-order-6">
                    <label for="remark">备注（可选）</label>
                    <textarea id="remark" v-model="remark" class="textarea" rows="2" placeholder="remark 字段，留空按默认提交" />
                  </div>

                  <!-- Submit Action Bar -->
                  <div class="action-bar m-order-7">
                    <span class="field-hint">编辑状态自动按账号保存</span>
                    <div class="action-bar-buttons">
                      <button
                        type="button"
                        class="btn btn-lg"
                        :disabled="previewLoading || submitLoading"
                        @click="requestSubmit(true)"
                      >
                        {{ submitLoading ? '处理中…' : '预览请求' }}
                      </button>
                      <button
                        type="button"
                        class="btn btn-primary btn-lg"
                        :disabled="submitLoading"
                        @click="requestSubmit(false)"
                      >
                        <span v-if="submitLoading" class="spinner" />
                        {{ submitLoading ? '提交中…' : '确认签到' }}
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              <!-- Preview Result -->
              <div v-if="preview" class="stack-sm">
                <div v-if="preview.warning" class="banner banner-warn">
                  <span class="banner-content">{{ preview.warning }}</span>
                </div>
                <details v-if="preview.payload" class="accordion" open>
                  <summary>预览请求体（{{ preview.payload.url }}）</summary>
                  <div class="accordion-body">
                    <pre class="result-pre scroll-thin">{{ JSON.stringify(preview.payload, null, 2) }}</pre>
                  </div>
                </details>
              </div>

              <!-- Submission Result -->
              <div v-if="result" class="stack-sm">
                <div class="banner" :class="result.ok ? 'banner-ok' : 'banner-error'">
                  <span class="banner-content">
                    <strong>{{ result.ok ? '✓' : '✗' }}</strong>
                    <span>{{ result.message }}</span>
                  </span>
                </div>
                <div v-if="result.warning" class="banner banner-warn">
                  <span class="banner-content">{{ result.warning }}</span>
                </div>
                <div
                  v-if="result.mail && !result.mail.skipped"
                  class="banner"
                  :class="result.mail.sent ? 'banner-ok' : 'banner-warn'"
                >
                  <span class="banner-content">
                    {{ result.mail.sent ? '结果邮件已发送' : `结果邮件未发送：${result.mail.error || '未知原因'}` }}
                  </span>
                </div>
                <div v-else-if="result.mail && result.mail.skipped" class="banner banner-info">
                  <span class="banner-content">{{ result.mail.error }}</span>
                </div>

                <details v-if="result.raw" class="accordion">
                  <summary>服务端原始返回</summary>
                  <div class="accordion-body">
                    <pre class="result-pre scroll-thin">{{ result.raw }}</pre>
                  </div>
                </details>
                <details v-if="result.payload" class="accordion">
                  <summary>提交的请求体</summary>
                  <div class="accordion-body">
                    <pre class="result-pre scroll-thin">{{ JSON.stringify(result.payload, null, 2) }}</pre>
                  </div>
                </details>
              </div>
            </template>
          </div>
        </section>
      </div>
    </main>

    <!-- Mobile 2-Tab Bottom Navigation Bar -->
    <nav v-if="!loading && me.dgsx?.entered" class="mobile-bottom-nav" aria-label="移动端导航">
      <button
        type="button"
        class="mobile-nav-btn"
        :class="{ active: mobileTab === 'checkin' }"
        @click="switchMobileTab('checkin')"
      >
        <svg class="icon icon-lg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
          <path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z" />
          <circle cx="12" cy="10" r="3" />
        </svg>
        <span>签到</span>
      </button>

      <button
        type="button"
        class="mobile-nav-btn"
        :class="{ active: mobileTab === 'automation' }"
        @click="switchMobileTab('automation')"
      >
        <span class="mobile-nav-dot" :style="{ background: autoDotColor }" />
        <svg class="icon icon-lg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="12" cy="12" r="10" />
          <polyline points="12 6 12 12 16 14" />
        </svg>
        <span>自动与邮件</span>
      </button>
    </nav>

    <!-- Address Editor Modal / Mobile Bottom Sheet -->
    <div v-if="editing" class="modal-backdrop" @click.self="editing = false">
      <div class="modal-sheet" role="dialog" aria-modal="true" aria-labelledby="edit-modal-title">
        <div class="modal-handle" />
        <div class="modal-head">
          <div class="card-title-group">
            <h2 id="edit-modal-title" class="card-title">编辑岗位地址</h2>
            <p class="card-desc">搜索新地址、手填字段或一键生成岗位误差内的合规坐标</p>
          </div>
          <button type="button" class="icon-btn" aria-label="关闭窗口" @click="editing = false">×</button>
        </div>

        <div class="modal-body stack">
          <div class="subcard row-between" style="flex-wrap: wrap; gap: 8px">
            <div class="grow" style="min-width: 170px">
              <div style="font-size: 12.5px; font-weight: 650">一键生成合规坐标</div>
              <div class="field-hint">在允许误差内随机取点并反查地址，保持坐标与文本自洽。</div>
            </div>
            <button type="button" class="btn btn-sm btn-soft" :disabled="editSearching" @click="generateCompliantPoint">
              <span v-if="editSearching" class="spinner" />
              生成合规坐标
            </button>
          </div>

          <div class="field search-box">
            <label for="edit-search">搜索地址（Photon）</label>
            <div class="search-bar">
              <input
                id="edit-search"
                v-model="editQuery"
                class="input grow"
                placeholder="例如 成都市武侯区吉泰三路"
                @keyup.enter="searchForEdit"
              />
              <button type="button" class="btn" :disabled="editSearching" @click="searchForEdit">
                <span v-if="editSearching" class="spinner" />
                {{ editSearching ? '搜索中' : '搜索' }}
              </button>
            </div>
            <div v-if="editResults.length" class="search-results scroll-thin">
              <button
                v-for="(place, i) in editResults"
                :key="i"
                type="button"
                class="search-result-item"
                @click="pickEditPlace(place)"
              >
                <span class="search-result-name">{{ place.displayName }}</span>
                <span class="search-result-coord mono">{{ formatCoord(place.lon, place.lat) }}</span>
              </button>
              <div class="search-provider">数据源：{{ editProvider }}</div>
            </div>
          </div>

          <div class="field">
            <label for="edit-address">签到地址（address）</label>
            <textarea
              id="edit-address"
              v-model="editAddress"
              class="textarea textarea-addr"
              rows="2"
              placeholder="会作为 address 提交"
              @keydown.enter.prevent
            />
          </div>

          <div class="field">
            <label for="edit-name">签到点名称（shouldSignAddress）</label>
            <textarea
              id="edit-name"
              v-model="editName"
              class="textarea textarea-addr"
              rows="2"
              placeholder="留空则与签到地址保持一致"
              @input="editNameTouched = true"
              @keydown.enter.prevent
            />
          </div>
        </div>

        <div class="modal-foot">
          <button type="button" class="btn" @click="editing = false">取消</button>
          <button type="button" class="btn btn-primary" @click="applyAddressEditor">应用修改</button>
        </div>
      </div>
    </div>

    <!-- Confirm Check-in Modal / Mobile Bottom Sheet -->
    <div v-if="confirmOpen" class="modal-backdrop" @click.self="confirmOpen = false">
      <div class="modal-sheet" role="dialog" aria-modal="true" aria-labelledby="confirm-modal-title">
        <div class="modal-handle" />
        <div class="modal-head">
          <div class="card-title-group">
            <h2 id="confirm-modal-title" class="card-title">确认提交签到</h2>
            <p class="card-desc">请最后核对即将发送给超星服务端的签到信息</p>
          </div>
          <button type="button" class="icon-btn" aria-label="关闭窗口" @click="confirmOpen = false">×</button>
        </div>

        <div class="modal-body stack">
          <div v-if="overOffset" class="banner banner-warn">
            <span class="banner-content">
              当前选点距岗位 {{ distance }} 米，超出允许误差（{{ allowOffset }} 米）。系统仍允许提交，最终结果由超星服务端裁定。
            </span>
          </div>

          <div class="confirm-summary">
            <div class="confirm-row">
              <span class="label">签到班次</span>
              <span class="val">
                <span class="badge badge-blue">{{ type === 1 ? '下班签到' : '上班签到' }}</span>
              </span>
            </div>
            <div class="confirm-row">
              <span class="label">签到地址</span>
              <span class="val">{{ address }}</span>
            </div>
            <div v-if="shouldSignAddress.trim()" class="confirm-row">
              <span class="label">签到点名</span>
              <span class="val">{{ shouldSignAddress }}</span>
            </div>
            <div class="confirm-row">
              <span class="label">距岗位</span>
              <span class="val tnum">{{ distance ?? '—' }} 米 / 允许 {{ allowOffset }} 米</span>
            </div>
            <div class="confirm-row">
              <span class="label">提交坐标</span>
              <span class="val mono">{{ bd09Point[0].toFixed(6) }}, {{ bd09Point[1].toFixed(6) }} (BD-09)</span>
            </div>
            <div class="confirm-row">
              <span class="label">offset 策略</span>
              <span class="val">{{ useRandomOffset ? `随机 (< ${randomOffsetLimit} 米)` : '按实际距离提交' }}</span>
            </div>
          </div>
        </div>

        <div class="modal-foot">
          <button type="button" class="btn" @click="confirmOpen = false">返回检查</button>
          <button type="button" class="btn btn-primary" :disabled="submitLoading" @click="executeSubmit(false)">
            <span v-if="submitLoading" class="spinner" />
            确认提交签到
          </button>
        </div>
      </div>
    </div>

    <!-- Multi-Account Switcher Modal / Mobile Bottom Sheet -->
    <div v-if="accountModalOpen" class="modal-backdrop" @click.self="accountModalOpen = false">
      <div class="modal-sheet" role="dialog" aria-modal="true" aria-labelledby="account-modal-title">
        <div class="modal-handle" />
        <div class="modal-head">
          <div class="card-title-group">
            <h2 id="account-modal-title" class="card-title">多账号切换</h2>
            <p class="card-desc">各账号独立保存登录 Cookie、岗位坐标与每日自动签到计划</p>
          </div>
          <button type="button" class="icon-btn" aria-label="关闭窗口" @click="accountModalOpen = false">×</button>
        </div>

        <div class="modal-body stack">
          <div v-if="savedAccounts.length === 0" class="muted" style="text-align: center; padding: 18px 0">
            暂无已保存账号会话
          </div>

          <div v-else class="account-list">
            <div v-for="acc in savedAccounts" :key="acc.key" class="account-item" :class="{ active: acc.isCurrent }">
              <div class="account-item-main">
                <img v-if="acc.photoUrl" :src="acc.photoUrl" alt="" class="user-avatar" style="width: 34px; height: 34px" />
                <span v-else class="user-avatar-fallback" style="width: 34px; height: 34px; font-size: 13px">
                  {{ accountTitle(acc).slice(0, 1).toUpperCase() }}
                </span>

                <div class="account-meta">
                  <div class="account-name-row">
                    <span class="account-name">{{ accountTitle(acc) }}</span>
                    <span v-if="acc.isCurrent" class="badge badge-blue">当前</span>
                    <span v-if="acc.dgsxEntered" class="badge badge-ok">已接入实习</span>
                    <span v-else class="badge badge-warn">待接入</span>
                    <span
                      v-if="acc.autoSignEnabled && acc.autoSignArmed && !acc.autoSignPaused"
                      class="badge badge-ok"
                    >
                      自动签到就绪
                    </span>
                  </div>
                  <div class="account-sub mono">
                    <span v-if="acc.alias && (acc.realname || acc.uname)">{{ acc.realname || acc.uname }} · </span>
                    UID {{ acc.uid }} · FID {{ acc.fid }}
                  </div>
                </div>

                <div class="account-actions">
                  <button
                    v-if="!acc.isCurrent"
                    type="button"
                    class="btn btn-sm btn-primary"
                    :disabled="Boolean(accountSwitchingKey)"
                    @click="switchAccount(acc)"
                  >
                    <span v-if="accountSwitchingKey === acc.key" class="spinner" />
                    切换
                  </button>
                  <button
                    type="button"
                    class="btn btn-sm btn-ghost"
                    @click="aliasEditingKey === acc.key ? (aliasEditingKey = '') : startEditAlias(acc)"
                  >
                    备注
                  </button>
                  <button
                    type="button"
                    class="btn btn-sm btn-danger"
                    title="移除该账号的服务端会话（停止其自动签到）"
                    :disabled="Boolean(accountRemovingKey)"
                    @click="removeAccount(acc)"
                  >
                    <span v-if="accountRemovingKey === acc.key" class="spinner" />
                    移除
                  </button>
                </div>
              </div>

              <div v-if="aliasEditingKey === acc.key" class="account-alias-row">
                <input
                  v-model="aliasDraft"
                  class="input"
                  style="height: 32px; font-size: 12.5px"
                  placeholder="输入备注名（留空可清除）"
                  maxlength="32"
                  @keydown.enter.prevent="saveAlias(acc)"
                />
                <button type="button" class="btn btn-sm btn-primary" :disabled="aliasSaving" @click="saveAlias(acc)">
                  保存
                </button>
                <button type="button" class="btn btn-sm" @click="aliasEditingKey = ''">取消</button>
              </div>
            </div>
          </div>

          <p class="field-hint">
            「移除」会删除该账号在服务端的登录 Cookie 并停止其自动签到；「添加新账号」会保留现有全部账号会话。
          </p>
        </div>

        <div class="modal-foot">
          <button type="button" class="btn" @click="accountModalOpen = false">关闭</button>
          <button type="button" class="btn btn-primary" @click="addNewAccount">+ 添加新账号</button>
        </div>
      </div>
    </div>

    <!-- Floating Toast -->
    <div v-if="tip" class="toast" role="status" aria-live="polite" @click="showTip('')">
      <span class="toast-dot" />
      <span class="grow">{{ tip }}</span>
    </div>
  </div>
</template>
