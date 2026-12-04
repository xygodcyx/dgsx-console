/**
 * 离线端到端验证（不碰真实超星）：
 * 起一个本地假 dgsx 服务，用真实的 dgsx 客户端模块跑一遍
 * 进入判定 → 菜单解析 → 签到页解析 → 提交表单 → 解析响应。
 *
 * 运行：node scripts/mock-verify.mjs
 */
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { createJiti } from '/Users/adlb/Code/HackProject/dgsx-console/node_modules/.pnpm/jiti@2.7.0/node_modules/jiti/lib/jiti.mjs'

const ROOT = '/Users/adlb/Code/HackProject/dgsx-console'
const HAR_PAGE = '/Users/adlb/Code/HackProject/har-dump/068_GET_v1231.dgsx.chaoxing.com_mobile_clockin_show/response.txt'
const PORT = 3999
const BASE = `http://127.0.0.1:${PORT}`

process.env.DGSX_BASE_OVERRIDE = BASE

const jiti = createJiti(import.meta.url, { interopDefault: true })
const dgsx = await jiti.import(`${ROOT}/server/utils/dgsx.ts`)
const { CookieJar } = await jiti.import(`${ROOT}/server/utils/cookie-jar.ts`)

const myapplyHtml = `<!doctype html><html><head><title>我的申请</title></head><body>
  <ul class="znavIcons-item" onclick="OpenUrl('/mobile/clockin/show?pcid=52141','签到');">签到</ul>
</body></html>`

const rawHar = await readFile(HAR_PAGE, 'utf8')
const start = rawHar.search(/<!doctype|<!DOCTYPE|<html/i)
const clockinHtml = start >= 0 ? rawHar.slice(start) : rawHar

/** 记录 mock 收到的提交表单 */
let received = null

const server = createServer((req, res) => {
  const url = new URL(req.url, BASE)
  if (url.pathname === '/dgsx/mobile/myapply') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(myapplyHtml)
    return
  }
  if (url.pathname === '/mobile/clockin/show') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(clockinHtml)
    return
  }
  if (url.pathname === '/mobile/clockin/addclockin2' && req.method === 'POST') {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      received = Object.fromEntries(new URLSearchParams(body))
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ success: true, info: { id: received.id, status: received.statusName } }))
    })
    return
  }
  res.writeHead(404, { 'content-type': 'text/plain' })
  res.end('not found')
})

const checks = []
function check(name, cond, detail = '') {
  checks.push({ name, ok: Boolean(cond), detail })
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? `  → ${detail}` : ''}`)
}

await new Promise((resolve) => server.listen(PORT, '127.0.0.1', resolve))
try {
  check('DGSX_BASE_OVERRIDE 生效', dgsx.dgsxBase('1231') === BASE, dgsx.dgsxBase('1231'))

  const jar = new CookieJar()
  const probe = await dgsx.probeDgsx(jar, BASE)
  check('probeDgsx 判定已进入', probe.kind === 'ok', probe.detail)

  const menus = await dgsx.fetchClockinMenus(jar, BASE)
  check('myapply 菜单解析', menus.length === 1 && menus[0].pcid === '52141', JSON.stringify(menus))

  const fields = await dgsx.fetchClockinFields(jar, BASE, '52141')
  check('签到页 clockinId', fields.clockinId === '518318399', fields.clockinId)
  check('签到页 workLocation', fields.workLocation === '117.977321,28.42424', fields.workLocation)
  check('签到页 workStart/workEnd', fields.workStart === '2026-12-03 09:00:00' && fields.workEnd === '2026-12-03 18:00:00', `${fields.workStart} → ${fields.workEnd}`)
  check('签到页 allowOffset', fields.allowOffset === '2000', fields.allowOffset)
  check('签到页岗位地址', fields.redAddressName === '江西省上饶市信州区茅家岭街道信江路', fields.redAddressName)

  const built = dgsx.buildClockinForm(fields, {
    pcid: '52141',
    address: '江西省上饶市信州区茅家岭街道信江路',
    lng: '117.977321',
    lat: '28.42424',
    type: 0,
    statusName: '上班',
    remark: 'verify',
    offset: 0,
    shouldSignAddress: '四川省成都市武侯区桂溪街道吉泰三路',
  })
  check('表单端点 addclockin2', built.path === '/mobile/clockin/addclockin2', built.path)
  check('表单 geolocation', built.fields.geolocation === '117.977321,28.42424', built.fields.geolocation)
  check('表单 shouldSignAddress 可覆盖', built.fields.shouldSignAddress === '四川省成都市武侯区桂溪街道吉泰三路', built.fields.shouldSignAddress)
  check('表单 changeLocation 取 #location', built.fields.changeLocation === '117.977321,28.42424', built.fields.changeLocation)

  const submit = await dgsx.submitClockin(jar, BASE, fields, {
    pcid: '52141',
    address: '江西省上饶市信州区茅家岭街道信江路',
    lng: '117.977321',
    lat: '28.42424',
    type: 0,
    statusName: '上班',
    remark: 'verify',
    offset: 1234,
    shouldSignAddress: '四川省成都市武侯区桂溪街道吉泰三路',
  })
  check('submitClockin 成功', submit.ok && submit.message === '打卡成功', `ok=${submit.ok} msg=${submit.message}`)
  check('mock 收到 20 个表单字段', received && Object.keys(received).length === 20, String(received && Object.keys(received).length))
  check('mock 收到 type=0', received?.type === '0', received?.type)
  check('mock 收到自定义 offset=1234', received?.offset === '1234', received?.offset)
  check('mock 收到自定义 shouldSignAddress', received?.shouldSignAddress === '四川省成都市武侯区桂溪街道吉泰三路', received?.shouldSignAddress)
} finally {
  server.close()
}

const failed = checks.filter((c) => !c.ok)
console.log(`\n${checks.length - failed.length}/${checks.length} 通过`)
process.exit(failed.length ? 1 : 0)
