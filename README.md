# 实习签到控制台 · dgsx-console

一个自托管的 **Nuxt 4 全栈应用**：用学习通账号登录（密码 / 二维码），进入实习实训系统，读取签到任务，然后在地图上自由选点、输入任意地址与经纬度，一键完成签到。

> 定位：个人自用的「桌面端兼容层 + 签到工作台」。签到接口本身没有签名，难的是登录态和实习应用的免登票据；这个项目把这两步都放到了你自己的服务端。
>
> 使用前请确认：你签的是自己真实在岗的班次，只是换了个方式把请求发出去。服务端如果启用了 Wi-Fi/照片/审批校验，这里帮不上忙，也不该帮。

---

## 一、能做什么

- **账号密码登录**：复刻 passport2 的 `fanyalogin`，账号密码在服务端用 AES-128-CBC 加密后提交，不落库。
- **二维码登录**：服务端取二维码图片 → 转 dataURL 返回前端；轮询扫码状态，过期自动换新码。
- **自动进入实习系统**：走学习通应用中心 `getAppInfo` 链路，拿到免登入口后跟随 302，在服务端建立 dgsx 的 `JSESSIONID`。
- **签到任务管理**：从 `myapply` 菜单里解析所有 `/mobile/clockin/show?pcid=...` 入口，可切换任务。
- **签到地址自由选**：Leaflet 地图点选（高德标准/卫星瓦片，免 key）、地址搜索（Photon）、手动输入经纬度（WGS-84 / GCJ-02 / BD-09），提交前自动换算成签到页需要的百度坐标。
- **预览与提交**：先 dry-run 看完整请求体与距离，再确认提交；结果、原始返回、警告都会回显。
- **记住上次编辑**：地址、坐标、签到点名称、备注、上下班、offset 模式按账号存在服务端（`.data/accounts.json`），换设备/重启服务后仍在。
- **自动签到**：每天 08:30–09:00（北京时间）按账号随机一个时刻自动提交，默认开启但要「手动签到成功一次」才武装；可随时暂停/恢复。多人登录按 `fid:uid` 隔离数据与调度。
- **合规坐标**：编辑器里一键在岗位附近（允许误差以内）生成随机点并反查地址，让 `geolocation`、`offset`、`address` 三者自洽，服务端按坐标复算也挑不出矛盾。
- **签到结果邮件**：默认走 QQ 邮箱 SMTP；每次签到（手动或自动）后把签到地址、签到时间、实际结果（成功/失败与服务端原话）发到可随时修改的接收邮箱。授权码只存服务端，不下发浏览器。

## 二、技术栈

| 层 | 选型 |
| --- | --- |
| 框架 | Nuxt 4.7 / Vue 3.5 / TypeScript 5.9（`ssr: false`，Nitro API） |
| 地图 | Leaflet 1.9 + 高德瓦片（标准 / 卫星可切换，免 key） |
| 地理编码 | Photon（搜索，主）/ Nominatim（逆地理，主；搜索备选），服务端代理 + 限流 + 10 分钟缓存 |
| 会话 | 服务端 JSON 文件（`.data/sessions.json`），Cookie `dgsx_sid`（httpOnly, SameSite=Lax） |
| 账号数据 | 服务端 JSON 文件（`.data/accounts.json`），按 `fid:uid` 隔离：记住的编辑状态 + 自动签到状态 |
| 邮件 | nodemailer（SMTP，默认 `smtp.qq.com:465`，也支持自定义服务器） |
| 解析 | cheerio 解签到页隐藏字段 |
| 运行时 | Node.js 22+，pnpm |

## 三、运行

```bash
cd dgsx-console

# 依赖（本机 pnpm store 在仓库根目录的 node_modules/.pnpm-store）
pnpm install --store-dir ../node_modules/.pnpm-store/v11

# 开发
pnpm dev                       # http://localhost:3000

# 生产构建
pnpm build
PORT=3000 node .output/server/index.mjs

# 类型检查
pnpm typecheck

# 离线端到端自检（起一个本地假 dgsx，不访问真实超星）
pnpm verify:mock

# 自动签到时间/选点校验、邮件内容校验（都不连真实服务）
pnpm verify:auto
pnpm verify:mail
```

不需要任何环境变量；`DGSX_BASE_OVERRIDE` 只在离线自检里被临时设置，把 dgsx 主机指向本地假服务，正常运行时不要设它。`PORT` / `HOST` 由 Nitro 读取。会话文件写在进程工作目录的 `.data/` 下，删掉即登出所有设备。

## 四、使用流程

1. 打开 `/login`，用账号密码或学习通 App 扫码登录。
2. 登录成功会自动尝试进入「实习」应用：
   - 走应用中心：`homePage` → 找到「实习/签到/岗位」应用 → `getTallyInfo` → `getAppInfo` → 跟随免登 `url` → `myapply` 探活。
   - 若自动进入失败（应用不在首页、或需要额外上下文），页面会让粘贴一次入口链接（手机学习通里「实习」应用的 `https://uc.chaoxing.com/mobile/openApp?code=...`），服务端跟随一次即可，Cookie 落在会话里。
3. 工作台左侧选签到任务，右侧地图选点 / 搜地址 / 填经纬度；「距岗位 X 米 / 允许 Y 米」会实时算。地图右上角可在「标准 / 卫星」之间切换，搜索走 Photon，逆地理走 Nominatim。
   - 地址**默认留空**，不会自动填岗位地址；点「编辑岗位地址」打开编辑器，可先搜地点（Photon），选中后自动带出地址和坐标，也可以直接手填地址。
   - 编辑器里的「签到地址（address）」和「签到点名称（shouldSignAddress）」分别对应表单两个字段；名称留空时跟地址一致。
   不登录也能单独验地图：打开 `/map-test`。
4. 「预览请求」看 dry-run 的请求体；「确认签到」真正提交。距离超限会提示，但仍放行（与页面弹确认一致，最终由服务端裁定）。
5. 「编辑岗位地址」只会更新 `address`、`shouldSignAddress` 和选中的坐标；距离与 `offset` 仍按签到页的岗位坐标计算，最终收不收由服务端裁定。
6. 距离徽章旁边有个默认勾选的「offset 随机（<允许误差 米）」：勾着时提交的 `offset` 会在 `0 ~ min(allowOffset-1, 1999)` 里随机，不勾就用实际距离。注意：服务端如果自己按 `geolocation` 复算距离，随机 `offset` 并不能骗过它，此时用编辑器里的「生成合规坐标」。
7. 左侧「自动签到」：默认开启，但状态是「待手动签到激活」；手动成功提交一次后变「已就绪」，服务端会在 08:30–09:00 之间该账号的随机时刻自动签一次（每人每天一次）。可以「暂停 / 恢复」，窗口内没跑成会显示原因。
8. 地址、坐标、备注、上下班、offset 模式都会自动记住（按账号隔离）；换账号登录或换设备登录同一账号都能恢复。
9. 页面底部「邮件通知」：默认 QQ 邮箱。填发件邮箱 + SMTP 授权码（QQ 邮箱「设置 → 账户 → 开启 IMAP/SMTP 服务」生成，不是 QQ 密码）+ 接收邮箱，点「保存邮件设置」，再点「发送测试邮件」确认能收到。之后每次签到（含自动签到）都会发一封结果邮件，主题带成功/失败与时间，正文含签到地址、签到时间、坐标、offset、距岗位距离、服务端原始返回。

## 五、API 一览

所有接口都在 Nitro 下，路径见 `server/api/`。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/api/auth/login` | `{uname,password}` → 登录 + userinfo + 尝试进入 dgsx |
| POST | `/api/auth/qr` | 生成二维码，返回 `{key, image(dataURL), uuid}` |
| GET | `/api/auth/qr/:key` | 轮询：`waiting / scanned / confirmed / expired / canceled / error` |
| POST | `/api/auth/logout` | 退出当前浏览器会话（服务端保留，供自动签到；彻底清除删 `.data/sessions.json`） |
| GET | `/api/me` | `{authenticated, user?, dgsx?}` |
| POST | `/api/chaoxing/enter` | 自动进入 dgsx；可带 `{entryUrl}` 手动入口 |
| GET | `/api/clockin/tasks` | 解析 `myapply` 菜单，返回签到任务列表 |
| GET | `/api/clockin/preview?pcid=` | 取签到页字段 + 岗位坐标（BD-09） |
| POST | `/api/clockin/submit` | `{pcid,address,lng,lat,system,type,statusName,remark,shouldSignAddress,offset,dryRun}`；`offset` 不传用实际距离，传了就用该值提交 |
| POST | `/api/clockin/compliant` | `{pcid}` → 在岗位附近生成合规点 `{lng,lat,system,address,distanceMeters,allowOffset}` |
| GET | `/api/settings` | 当前账号记住的设置 + 自动签到状态 + `nextRunAt` |
| POST | `/api/settings` | `{settings?, autoSign?:{enabled?,paused?}, mail?:{...}}` → 保存并返回最新状态（邮件设置回传脱敏后的结果） |
| POST | `/api/mail/test` | 用当前账号保存的 SMTP 配置发一封测试邮件 |
| GET | `/api/geo/search?q=` | 地址 → 候选点（WGS-84） |
| GET | `/api/geo/reverse?lat=&lon=` | 坐标 → 地址 |

`system` 取值 `wgs84 | gcj02 | bd09`，提交时统一先转 BD-09 再拼 `geolocation`，`offset` 用本地 haversine 计算（绕开页面 `GetDistance` 经纬度传反的旧 bug）。

## 六、关键实现说明

### 登录加密
passport 前端用 CryptoJS：

```js
const key = CryptoJS.enc.Utf8.parse('u2oh6Vu^HWe4_AES')
CryptoJS.AES.encrypt(CryptoJS.enc.Utf8.parse(message), key, {
  iv: key, mode: CryptoJS.mode.CBC, padding: CryptoJS.pad.Pkcs7,
})
// 取 Base64(ciphertext) 作为 uname / password
```

服务端等价实现见 `server/utils/crypto.ts`：`aes-128-cbc`，key 同时作为 IV，PKCS7 填充。`refer` 字段被表单二次编码（`https%253A%252F%252F...`），代码里先用 `encodeURIComponent` 再交给 `URLSearchParams`。

### 二维码
- `GET /login?fid=&newversion=true&refer=...` 的 HTML 里藏 `#uuid` 和 `#enc`（服务端签发）。
- 图片：`GET /createqr?uuid=<uuid>&fid=-1`（JPEG）。
- 轮询：`POST /getauthstatus/v2`，`type` 语义：`3` 等待、`4` 已扫待确认（带昵称/头像）、`2` 失效、`6` 取消、`7` 错误；`status:true` 即确认。
- 失效时 `POST /refreshQRCode` 换 `{uuid,enc}`，前端无需重建会话。

### 应用中心免登
`v1.chaoxing.com/mobile/homePage` 的应用卡片会调 `openApp(mAppId, appId, icon, name)`：
`addAppVisit` → `getTallyInfo(id=appId&mAppId=...)` → `getAppInfo(...)` 返回
`{status, appFid, url: 'https://uc.chaoxing.com/mobile/openApp?code=<base64 auth URL>', info:{openAddr,...}}`。
跟随这个 `url` 时，`uc → auth.chaoxing.com/connect/oauth2/authorize → redirect_uri` 会把 `JSESSIONID` 种到 `v<fid>.dgsx.chaoxing.com`，从而无需手动 `wfw_token`。

### 地图与坐标
底图用高德瓦片（`webrd0x.is.autonavi.com` 标准、`webst0x.is.autonavi.com` 卫星），免 API key。高德瓦片是 **GCJ-02** 坐标系，而站内数据统一用 **WGS-84**：`MapPicker.client.vue` 显示前把 WGS-84 → GCJ-02，点选/拖拽后再 GCJ-02 → WGS-84，这样底图和标记不会错位；提交签到前再按 `system` 转成 BD-09。
地址搜索走 Photon（`photon.komoot.io`），无需 key，中文查询可用但结果偏 POI/行政区粒度过粗；逆地理用 Nominatim，中文街道更细。两者都做了 10 分钟内存缓存与简单限速。
> 高德瓦片是公开的网页瓦片地址，不保证长期稳定；若哪天失效，改 `TILES` 里的 URL 即可换回 OSM/CARTO。

### 签到页
隐藏字段（`#clockinId`、`#recruitId`、`#workLocation`、`#workAddress`、`#isOnTimeSign`、`.should_bntover` 的上下班时间等）由 cheerio 解析；`isOnTimeSign==1` 走 `/mobile/clockin/addclockin2`，否则 `/mobile/clockin/addclockin`，POST 表单字段与页面 `saveClokin` 完全一致，附带 `X-Requested-With: XMLHttpRequest`。其中 `address`、`shouldSignAddress` 由前端编辑（默认留空，可搜索填入），`shouldSignAddress` 为空时回退到 `.redAddressName` / `workAddress`；`offset` 可被前端覆盖（默认在允许误差内随机），见 `buildClockinForm(fields, { shouldSignAddress, offset })`。

### 自动签到与多用户
调度器在 `server/plugins/auto-sign.ts`，每 20 秒跑一次 `runAutoSignTick()`：读 `.data/accounts.json` 里每个账号的 `autoSign`，只在 08:30–09:00（`Asia/Shanghai`）窗口、且 `enabled && armed && !paused` 时，按 `hash(账号key:日期) % 30` 算一个当天的随机分钟，到点只跑一次。
运行时会挑该账号最近一条「已进入 dgsx」的服务端会话（`.data/sessions.json`），重新取签到页字段，然后用 `choosePoint()` 选点：记住的坐标在允许误差内就原样用；太远就在岗位附近随机取点（保证 `geolocation` 与 `offset` 自洽）。结果（成功 / 失败 / 错过窗口）写回该账号的 `autoSign.lastResult`。
手动提交成功会调 `armAfterManualSuccess()` 把 `armed` 置真，这就是「必须先手动签一次」。「退出」只清浏览器 cookie、服务端会话保留，所以切到另一个账号后，前一个账号的自动签到仍能继续跑；要彻底断开某个账号，删 `.data/sessions.json` 里对应记录或等 7 天 TTL。
多用户：`accounts` 用 `fid:uid` 作 key，设置与自动签到互不影响；浏览器用各自的 `dgsx_sid` cookie 区分会话，天然隔离。

### 邮件通知
签到成功后（手动提交在 `server/api/clockin/submit.post.ts`，自动签到在 `server/utils/auto-sign.ts`）统一调 `sendSigninMail()`：按 `fid:uid` 取出该账号的 `mail` 设置，用 nodemailer 连 SMTP（默认 QQ：`smtp.qq.com:465`、SSL），组装纯文本 + HTML 邮件。没配置完整（缺发件邮箱/授权码/收件邮箱）就静默跳过，发送失败只在签到结果里加一条提示，绝不让邮件把签到搞失败。邮件主题形如 `【签到成功】每日签到 · 12-05 08:47`，正文包含签到地址、签到点名称、签到时间（Asia/Shanghai）、BD-09 坐标、提交 offset、实际距岗位、允许误差、触发方式（手动/自动）与服务端返回。

## 七、安全与边界

- **凭据**：密码只在登录请求里出现，不写日志、不入库；会话里存的是登录后的 Cookie（`.data/sessions.json`），请把它当成敏感文件，别提交到公开仓库。
- **邮箱授权码**：SMTP 授权码明文存在 `.data/accounts.json`（与登录 Cookie 同级），接口只下发「是否已设置」，不回传授权码本身；但拿到这个文件的人仍能发信，`.data/` 不要外传。
- **Cookie 过期**：`JSESSIONID` 会过期；页面右上角「刷新任务」会重新走一次 `myapply`，失效时回登录页。
- **服务端限制**：距离验证（`allowOffset`）、拍照、Wi-Fi、GPS 现场校验都由服务端决定。能保证的是「表单内部自洽」：`geolocation` 在允许误差内、`offset` 与坐标一致、`address` 按坐标反查而来；`allowOffset=0`、要求现场照片或 Wi-Fi 的班次，这套办法仍然无效。
- **自动签到的前提**：服务端保存的登录会话还有效（TTL 7 天，Cookie 过期则失败并记录原因）；开启期间不要手动退出登录。
- **合规**：这是给个人桌面端使用、补齐 jsBridge 缺失的兼容层，不是批量代签工具。请只对自己真实在岗的班次使用。账号被风控、考勤被追责的风险由使用者承担。

## 八、排错

| 现象 | 排查 |
| --- | --- |
| 登录提示「用户名或密码错误」 | 账号名可能是手机号/学号，注意大小写；开了双因子的账号请改用扫码 |
| 登录成功但进不去实习应用 | 点「自动进入实习系统」看尝试记录；仍不行就把手机里「实习」应用的入口链接粘过来 |
| 读不到签到任务 | `myapply` 里可能没有签到入口（计划未配置），或 `JSESSIONID` 已失效 → 刷新/重登 |
| 地图白屏 | Leaflet 瓦片走 CARTO，网络受限时可手动填经纬度；地图只是辅助 |
| 预览里 offset 很大 | 坐标不在岗位附近，或坐标系选错（提交会先换算成 BD-09） |
| 提交返回「打卡成功」但看不到记录 | dgsx 页面本身有缓存，重新进任务或刷新列表 |

## 九、目录

```
dgsx-console/
├── app/
│   ├── app.vue
│   ├── assets/css/main.css
│   ├── components/MapPicker.client.vue   # Leaflet 选点
│   └── pages/{index,login,dashboard}.vue
├── server/
│   ├── api/…                             # Nitro 路由
│   └── utils/
│       ├── chaoxing.ts                   # passport 登录 / 二维码 / userinfo
│       ├── dgsx.ts                       # 应用中心免登 / 菜单 / 签到页 / 提交
│       ├── cookie-jar.ts                 # 简易 CookieJar
│       ├── crypto.ts                     # passport AES
│       ├── upstream.ts                   # 手动跟随 302 的 fetch
│       ├── geo-proxy.ts                  # Photon 搜索 / Nominatim 逆地理代理
│       ├── session.ts                    # 文件会话
│       ├── accounts.ts                   # 按账号隔离的设置 + 自动签到状态 + 邮件配置
│       ├── auto-sign.ts                  # 时间窗口 / 随机时刻 / 合规选点 / 执行
│       └── mailer.ts                     # 邮件组装 / nodemailer 发送 / 脱敏
├── scripts/mock-verify.mjs               # 离线端到端自检
├── scripts/auto-sign-check.mjs           # 自动签到纯函数校验（时间窗口/选点）
├── scripts/mail-check.mjs                # 邮件内容/脱敏校验（不连 SMTP）
├── server/plugins/auto-sign.ts           # 每 20s 的自动签到调度器
├── docs/                                 # 地图标准/卫星截图（验证记录用）
└── shared/{types,geo}.ts                 # 前后端共享类型与坐标转换
```

HAR 分析材料在上级目录 `../../har-dump/`（签到链路）和 `../../har-dump-login/`（登录链路），只作研究记录，不参与构建。

## 十、验证记录

已实际跑过并留档的：

| 项 | 结果 |
| --- | --- |
| `pnpm typecheck` | exit 0 |
| `pnpm build` | exit 0（Nuxt 4.7.1 / Nitro 2.14.0） |
| `pnpm verify:mock` | 17/17 通过：进入判定、菜单解析、签到页字段、`addclockin2` 端点、20 个表单字段、自定义 `shouldSignAddress`、自定义 `offset=1234`、提交响应 |
| 真实 passport `/createqr` | 拿到 JPEG dataURL；`getauthstatus/v2` 返回 `waiting` |
| 真实 passport `/fanyalogin` | 假账号返回「用户名或密码错误」（加密与表单格式正确） |
| 真实 Nominatim | 搜索「上饶市信州区」有结果；`28.42424,117.977321` 逆地理到茅家岭街道 |
| 无头 Chrome | `/login` 渲染正常；未登录 `/dashboard` 被跳回登录页 |
| 高德底图 | `/map-test` 无头截图：标准图见 `docs/map-road.png`，卫星图见 `docs/map-satellite.png`，标记落在上饶幼专，无「API KEY REQUIRED」水印 |
| Photon 搜索 | `/api/geo/search?q=茅家岭街道` → `provider: "photon"`，坐标 117.9567933,28.4261468 |
| 逆地理 | `/api/geo/reverse` → Nominatim 返回「上饶幼儿师范高等专科学校, 志敏东大道…」 |
| HAR 离线样本 | 用真实签到页 HTML（har-dump/068）解析出的字段与页面一致 |
| `pnpm verify:auto` | 14/14 通过：`clockParts` 时区、随机时刻落在 08:30–08:59、同一天确定、跨天变化、`nextRunAt` 边界、远处坐标自动校准到 2000 米内、近处坐标原样保留、无坐标随机点、无岗位坐标报错 |
| 设置接口 | 未登录 GET/POST `/api/settings` 均返回 `{ok:false,code:'AUTH'}`；服务启动日志有 `[auto-sign] scheduler started` |
| 自动签到调度 | 20s 定时器随 Nitro 插件启动；真实执行待真实账号在窗口内跑一次后确认 |
| `pnpm verify:mail` | 15/15 通过：主题含成功/失败与时间、正文含地址/时间/结果/坐标、HTML 转义、脱敏不下发授权码、`mailReady`、邮箱格式、nodemailer 能序列化整封邮件 |
| 邮件接口 | 未登录 `POST /api/mail/test` 返回 `{ok:false,code:'AUTH'}`；设置接口可保存/脱敏回传配置；真实 SMTP 发送待用户填授权码后验证 |

**尚未验证**：真实账号的「登录 → 进入实习系统 → 签到提交」。自动进入依赖你账号的首页应用与授权上下文，我没有你的账号，只能等你跑一遍；卡在哪一步把页面上的提示或服务端返回贴给我。
