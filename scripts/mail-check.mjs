/**
 * 邮件通知的离线校验：不连 SMTP，只验证「拼出来的邮件」和「配置脱敏」。
 * 运行：node scripts/mail-check.mjs
 */
import nodemailer from 'nodemailer'
import { createJiti } from '/Users/adlb/Code/HackProject/dgsx-console/node_modules/.pnpm/jiti@2.7.0/node_modules/jiti/lib/jiti.mjs'

const ROOT = '/Users/adlb/Code/HackProject/dgsx-console'
const jiti = createJiti(import.meta.url, { interopDefault: true })
const mailer = await jiti.import(`${ROOT}/server/utils/mailer.ts`)

const checks = []
function check(name, ok, detail = '') {
  checks.push(Boolean(ok))
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  → ${detail}` : ''}`)
}

const account = {
  key: '1231:256778991',
  uid: '256778991',
  fid: '1231',
  uname: '23160145',
  realname: '测试用户',
  settings: {
    address: '江西省上饶市信州区茅家岭街道信江路',
    system: 'wgs84',
    type: 0,
    remark: '',
    shouldSignAddress: '上饶幼专 · 实习岗位',
    useRandomOffset: true,
  },
  autoSign: {
    enabled: true,
    armed: true,
    paused: false,
    windowStart: '08:30',
    windowEnd: '09:00',
  },
  mail: {
    enabled: true,
    provider: 'qq',
    host: 'smtp.qq.com',
    port: 465,
    secure: true,
    user: 'sender@qq.com',
    pass: 'authorization-code',
    to: 'receiver@example.com',
    fromName: '签到控制台',
  },
  updatedAt: new Date().toISOString(),
}

const fields = {
  pcid: '52141',
  pageTitle: '每日签到',
  inputs: {},
  clockinId: '518318399',
  recruitId: '4270349',
  pcmajorid: '2578712',
  fid: '1231',
  cxid: '302941394',
  location: '117.977321,28.42424',
  workLocation: '117.977321,28.42424',
  workAddress: '江西省上饶市信州区茅家岭街道信江路',
  redAddressName: '江西省上饶市信州区茅家岭街道信江路',
  allowOffset: '2000',
  statusName: '上班',
  isOnTimeSign: '1',
  anywheresign: '0',
  workStart: '2026-12-03 09:00:00',
  workEnd: '2026-12-03 18:00:00',
  shouldStart: '',
  shouldEnd: '',
}

const info = {
  mode: 'manual',
  account,
  fields,
  address: '江西省上饶市信州区茅家岭街道信江路 88 号',
  shouldSignAddress: '上饶幼专 · 实习岗位',
  bd09: [117.977321, 28.42424],
  offset: 12,
  realOffset: 12,
  allowOffset: 2000,
  type: 0,
  statusName: '上班',
  ok: true,
  message: '打卡成功',
  raw: '<script>{"success":true}</script>',
  at: new Date('2026-12-05T08:47:12+08:00'),
}

const built = mailer.buildSigninMail(info)
check('主题包含「签到成功」', built.subject.includes('签到成功'), built.subject)
check('主题包含日期时间', /12-05 08:47/.test(built.subject), built.subject)
check('正文包含签到地址', built.text.includes('江西省上饶市信州区茅家岭街道信江路 88 号'))
check('正文包含签到时间', built.text.includes('2026-12-05 08:47:12'))
check('正文包含实际结果', built.text.includes('打卡成功'))
check('正文包含坐标与 offset', built.text.includes('117.977321, 28.42424') && built.text.includes('12 米'))
check('HTML 对脚本做了转义', built.html.includes('&lt;script&gt;') && !built.html.includes('<script>{"success"'))

const fail = mailer.buildSigninMail({ ...info, ok: false, message: '不在签到时间范围' })
check('失败邮件主题是「签到失败」', fail.subject.includes('签到失败'), fail.subject)
check('失败邮件正文带失败原因', fail.text.includes('不在签到时间范围'))

const masked = mailer.publicMail(account.mail)
check('脱敏后不下发授权码', !('pass' in masked) && masked.passSet === true)
check('mailReady 判定完整配置', mailer.mailReady(account.mail) === true)
check('mailReady 缺授权码为 false', mailer.mailReady({ ...account.mail, pass: '' }) === false)
check('邮箱格式校验', mailer.isEmail('a@b.com') && !mailer.isEmail('a@b'))

const transport = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'unix' })
const sent = await transport.sendMail({
  from: `"${account.mail.fromName}" <${account.mail.user}>`,
  to: account.mail.to,
  subject: built.subject,
  text: built.text,
  html: built.html,
})
check('nodemailer 能序列化这封邮件', Buffer.isBuffer(sent.message) && sent.message.length > 500, `${sent.message.length} bytes`)
check('序列化内容含收件人', sent.message.toString().includes('receiver@example.com'))

const passed = checks.filter(Boolean).length
console.log(`\n${passed}/${checks.length} 通过`)
process.exit(passed === checks.length ? 0 : 1)
