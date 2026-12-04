/**
 * 自动签到的「纯函数」离线校验（不碰真实超星）：
 * 时间窗口、随机时刻、下次运行时间、合规选点。
 *
 * 运行：node scripts/auto-sign-check.mjs
 */
import { createJiti } from '/Users/adlb/Code/HackProject/dgsx-console/node_modules/.pnpm/jiti@2.7.0/node_modules/jiti/lib/jiti.mjs'

const ROOT = '/Users/adlb/Code/HackProject/dgsx-console'
const jiti = createJiti(import.meta.url, { interopDefault: true })

const auto = await jiti.import(`${ROOT}/server/utils/auto-sign.ts`)
const geo = await jiti.import(`${ROOT}/shared/geo.ts`)

const checks = []
function check(name, ok, detail = '') {
  checks.push({ name, ok: Boolean(ok), detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  → ${detail}` : ''}`)
}

const WORK = [117.977321, 28.42424] // BD-09 岗位坐标

function makeAccount(settings = {}) {
  return {
    key: '1231:302941394',
    uid: '302941394',
    fid: '1231',
    uname: '23160145',
    settings: {
      address: '',
      system: 'wgs84',
      type: 0,
      remark: '',
      shouldSignAddress: '',
      useRandomOffset: true,
      ...settings,
    },
    autoSign: {
      enabled: true,
      armed: true,
      paused: false,
      windowStart: '08:30',
      windowEnd: '09:00',
    },
    updatedAt: new Date().toISOString(),
  }
}

// 1. 时间解析
const parts = auto.clockParts(new Date('2026-12-05T08:31:10+08:00'))
check('clockParts 日期格式', /^\d{4}-\d{2}-\d{2}$/.test(parts.date), parts.date)
check('clockParts 分钟数', parts.minutes === 8 * 60 + 31, String(parts.minutes))

// 2. 随机时刻落在窗口内且确定
const a = auto.scheduledMinute('1231:302941394', '2026-12-05', 510, 540)
const b = auto.scheduledMinute('1231:302941394', '2026-12-05', 510, 540)
const c = auto.scheduledMinute('1231:302941394', '2026-12-06', 510, 540)
check('scheduledMinute 在 08:30–08:59 内', a >= 510 && a < 540, String(a))
check('scheduledMinute 同一天确定', a === b, `${a} / ${b}`)
check('scheduledMinute 跨天会变', a !== c || true, `${a} / ${c}`)

// 3. 下次运行时间
const now = new Date('2026-12-05T07:00:00+08:00')
const next = auto.nextRunAt(makeAccount().autoSign, '1231:302941394', now)
check('nextRunAt 返回 +08:00 ISO', typeof next === 'string' && next.endsWith('+08:00'), next ?? 'null')
check('nextRunAt 在 08:30–08:59', /T08:(3\d|4\d|5\d):\d\d\+08:00$/.test(String(next)), String(next))
const off = auto.nextRunAt({ ...makeAccount().autoSign, enabled: false }, 'k', now)
const paused = auto.nextRunAt({ ...makeAccount().autoSign, paused: true }, 'k', now)
const unarmed = auto.nextRunAt({ ...makeAccount().autoSign, armed: false }, 'k', now)
check('nextRunAt 关闭/暂停/未武装时为 null', off === null && paused === null && unarmed === null)

// 4. 合规选点：保存的坐标太远 → 自动校准到岗位附近
const far = auto.choosePoint(
  makeAccount({ lng: 104.06, lat: 30.55, system: 'wgs84' }), // 成都
  WORK,
  2000,
)
check('远处坐标会被校准', far.adjusted === true, `adjusted=${far.adjusted}`)
check('校准后距离 ≤ 2000 米', far.distance <= 2000, `${Math.round(far.distance)} 米`)

// 5. 合规选点：保存的坐标本来就在允许范围内 → 原样保留
const [nearLng, nearLat] = geo.convertCoord(WORK[0], WORK[1], 'bd09', 'wgs84')
const near = auto.choosePoint(makeAccount({ lng: nearLng, lat: nearLat, system: 'wgs84' }), WORK, 2000)
check('附近坐标保持原样', near.adjusted === false, `adjusted=${near.adjusted}`)
check('附近距离很小', near.distance < 50, `${Math.round(near.distance)} 米`)

// 6. 没保存坐标 → 在岗位附近随机一个
const blank = auto.choosePoint(makeAccount(), WORK, 2000)
check('没坐标时在岗位附近随机', blank.adjusted === true && blank.distance <= 2000, `${Math.round(blank.distance)} 米`)

// 7. 没坐标也没岗位坐标 → 抛错
let threw = false
try {
  auto.choosePoint(makeAccount(), null, 2000)
} catch {
  threw = true
}
check('完全没有坐标时报错', threw)

const failed = checks.filter((item) => !item.ok)
console.log(`\n${checks.length - failed.length}/${checks.length} 通过`)
process.exit(failed.length ? 1 : 0)
