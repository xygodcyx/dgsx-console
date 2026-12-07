import type { AccountRecord, AutoSignState, ChaoxingUser, SessionRecord } from '../../shared/types'
import { convertCoord, haversineMeters, parseLngLat } from '../../shared/geo'
import { CookieJar } from './cookie-jar'
import { dgsxBase, fetchClockinFields, fetchClockinMenus, submitClockin } from './dgsx'
import { accountKey, listAccounts, markAutoResult } from './accounts'
import { sendSigninMail } from './mailer'
import { allSessions } from './session'

const TZ = 'Asia/Shanghai'

export interface ClockParts {
  date: string
  minutes: number
  seconds: number
}

export function clockParts(now = new Date()): ClockParts {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(now)
  const pick = (type: string) => parts.find((p) => p.type === type)?.value ?? '00'
  const hour = Number(pick('hour')) % 24
  return {
    date: `${pick('year')}-${pick('month')}-${pick('day')}`,
    minutes: hour * 60 + Number(pick('minute')),
    seconds: Number(pick('second')),
  }
}

export function toMinutes(value: string, fallback: number): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec(value || '')
  if (!m) return fallback
  return Number(m[1]) * 60 + Number(m[2])
}

function fnv1a(input: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

/** 每个用户每天一个固定但随机的时刻（决定性的，重启也不会变） */
export function scheduledMinute(key: string, date: string, start: number, end: number): number {
  const span = Math.max(1, end - start)
  return start + (fnv1a(`${key}:${date}`) % span)
}

function nextDateString(date: string): string {
  const d = new Date(`${date}T00:00:00+08:00`)
  d.setUTCDate(d.getUTCDate() + 1)
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`
}

/** 下一次自动签到时间（ISO，+08:00），没有则 null */
export function nextRunAt(auto: AutoSignState, key: string, now = new Date()): string | null {
  if (!auto.enabled || !auto.armed || auto.paused) return null
  const { date, minutes } = clockParts(now)
  const start = toMinutes(auto.windowStart, 510)
  const end = toMinutes(auto.windowEnd, 540)
  const today = scheduledMinute(key, date, start, end)
  const when = minutes < today ? date : nextDateString(date)
  const sched = when === date ? today : scheduledMinute(key, when, start, end)
  const hh = String(Math.floor(sched / 60)).padStart(2, '0')
  const mm = String(sched % 60).padStart(2, '0')
  return `${when}T${hh}:${mm}:00+08:00`
}

interface ChosenPoint {
  lng: number
  lat: number
  distance: number
  adjusted: boolean
}

/** 选点：能落在允许半径内就用保存的坐标；太远就在岗位附近随机一个（保证提交内容自洽） */
export function choosePoint(
  account: AccountRecord,
  work: [number, number] | null,
  allowOffset: number,
): ChosenPoint {
  const settings = account.settings
  const limit = Math.max(50, allowOffset || 2000)

  let point: { lng: number, lat: number, system: AccountRecord['settings']['system'] } | null = null
  if (Number.isFinite(settings.lng) && Number.isFinite(settings.lat)) {
    point = { lng: settings.lng as number, lat: settings.lat as number, system: settings.system }
  }

  if (point) {
    const [bdLng, bdLat] = convertCoord(point.lng, point.lat, point.system, 'bd09')
    const distance = work ? haversineMeters(work[0], work[1], bdLng, bdLat) : 0
    if (!work || distance <= limit * 0.98) {
      return { lng: bdLng, lat: bdLat, distance, adjusted: false }
    }
  }

  if (!work) {
    throw new Error('还没有保存签到坐标，先在页面上选一次点再开启自动签到')
  }

  // 在岗位附近 40 ~ min(allowOffset*0.35, 600) 米内随机取一点
  const radius = 40 + Math.random() * Math.max(10, Math.min(limit * 0.35, 600) - 40)
  const angle = Math.random() * Math.PI * 2
  const latRad = (work[1] * Math.PI) / 180
  const dLat = (radius * Math.cos(angle)) / 111320
  const dLng = (radius * Math.sin(angle)) / (111320 * Math.cos(latRad))
  const bdLng = work[0] + dLng
  const bdLat = work[1] + dLat
  return { lng: bdLng, lat: bdLat, distance: haversineMeters(work[0], work[1], bdLng, bdLat), adjusted: true }
}

function findSession(account: AccountRecord): SessionRecord | null {
  const key = accountKey(account)
  const candidates = allSessions()
    .filter((s) => s.user && accountKey(s.user) === key && s.dgsx?.entered && s.dgsx.baseUrl)
    .sort((a, b) => b.updatedAt - a.updatedAt)
  return candidates[0] ?? null
}

async function runOne(account: AccountRecord, date: string, _minutes: number): Promise<void> {
  const identity = { fid: account.fid, uid: account.uid }
  const nowIso = new Date().toISOString()
  const session = findSession(account)
  if (!session) {
    await markAutoResult(identity, {
      lastRunDate: date,
      lastRunAt: nowIso,
      lastResult: 'error',
      lastMessage: '没有可用的登录会话（Cookie 过期），请重新登录一次',
    })
    return
  }

  const baseUrl = session.dgsx?.baseUrl || dgsxBase(account.fid)
  const jar = new CookieJar(session.cookies, session.clientIp)

  try {
    let pcid = account.settings.pcid
    if (!pcid) {
      const menus = await fetchClockinMenus(jar, baseUrl)
      pcid = menus[0]?.pcid
    }
    if (!pcid) throw new Error('实习系统里没有找到签到任务')

    const fields = await fetchClockinFields(jar, baseUrl, pcid)
    const work = parseLngLat(fields.workLocation) ?? parseLngLat(fields.location)
    const allowOffset = Number(fields.allowOffset || 2000)
    const chosen = choosePoint(account, work, allowOffset)

    const address = account.settings.address || fields.workAddress
    const shouldSignAddress =
      account.settings.shouldSignAddress || fields.redAddressName || fields.workAddress
    const result = await submitClockin(jar, baseUrl, fields, {
      pcid: fields.pcid,
      address,
      lng: chosen.lng.toFixed(6),
      lat: chosen.lat.toFixed(6),
      type: 0,
      statusName: fields.statusName || '上班',
      remark: account.settings.remark,
      shouldSignAddress,
      offset: Math.round(chosen.distance),
    })

    const mail = await sendSigninMail({
      mode: 'auto',
      account,
      fields,
      address,
      shouldSignAddress,
      bd09: [chosen.lng, chosen.lat],
      offset: Math.round(chosen.distance),
      realOffset: Math.round(chosen.distance),
      allowOffset,
      type: 0,
      statusName: fields.statusName || '上班',
      ok: result.ok,
      message: result.message || '',
      raw: result.raw.slice(0, 500),
    })
    const mailNote = mail.sent ? '，结果邮件已发送' : mail.skipped ? '' : `，结果邮件发送失败：${mail.error ?? ''}`

    if (result.ok) {
      await markAutoResult(identity, {
        lastRunDate: date,
        lastRunAt: nowIso,
        lastResult: 'success',
        lastMessage: `${chosen.adjusted ? '坐标已自动校准到岗位附近，' : ''}签到成功（offset ${Math.round(chosen.distance)} 米）${mailNote}`,
      })
    } else {
      await markAutoResult(identity, {
        lastRunDate: date,
        lastRunAt: nowIso,
        lastResult: 'error',
        lastMessage: `${result.message || result.raw || '服务端拒绝了这次签到'}${mailNote}`,
      })
    }
  } catch (err) {
    await markAutoResult(identity, {
      lastRunDate: date,
      lastRunAt: nowIso,
      lastResult: 'error',
      lastMessage: err instanceof Error ? err.message : String(err),
    })
  }
}

let running = false

/** 调度器每 20 秒调用一次；窗口 08:30–09:00（上海时区），每人每天跑一次 */
export async function runAutoSignTick(now = new Date()): Promise<void> {
  if (running) return
  running = true
  try {
    const { date, minutes } = clockParts(now)
    const accounts = await listAccounts()
    for (const account of accounts) {
      const auto = account.autoSign
      if (!auto.enabled || !auto.armed || auto.paused) continue
      const start = toMinutes(auto.windowStart, 510)
      const end = toMinutes(auto.windowEnd, 540)
      const sched = scheduledMinute(account.key, date, start, end)
      const doneToday = auto.lastRunDate === date

      if (minutes > end) {
        if (!doneToday) {
          await markAutoResult(
            { fid: account.fid, uid: account.uid },
            {
              lastRunDate: date,
              lastResult: 'skipped',
              lastMessage: `今天错过了 ${auto.windowStart}–${auto.windowEnd} 的窗口，明天再试`,
            },
          )
        }
        continue
      }
      if (minutes < sched || doneToday) continue
      await runOne(account, date, minutes)
    }
  } finally {
    running = false
  }
}

export function accountIdentity(user: ChaoxingUser): { fid: string; uid: string } {
  return { fid: user.fid, uid: user.uid }
}
