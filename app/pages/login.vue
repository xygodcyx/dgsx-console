<script setup lang="ts">
import type { DgsxState, MeResponse, PlaywrightStatus, SavedAccountSummary } from '../../shared/types'

useHead({ title: '登录 · 实习签到控制台' })

const route = useRoute()
const isAddAccount = computed(() => route.query.add === '1' || route.query.add === 'true')

// 默认使用 Cookie 导入（应对服务器出口 IP 被超星 passport2 封禁的场景）
const mode = ref<'cookie' | 'playwright' | 'password' | 'qr'>('cookie')
const uname = ref('')
const password = ref('')
const cookieInput = ref('')
const showPassword = ref(false)
const busy = ref(false)
const error = ref('')
const notice = ref('')

// 已保存在服务端的登录账号，支持一键直达切换
const savedAccounts = ref<SavedAccountSummary[]>([])
const switchingKey = ref('')
const hasActiveSession = ref(false)

const qr = reactive({
  key: '',
  image: '',
  status: 'idle' as 'idle' | 'waiting' | 'scanned' | 'confirmed' | 'expired' | 'canceled' | 'error',
  message: '',
  nickname: '',
  photo: '',
})
let pollTimer: ReturnType<typeof setInterval> | null = null
let polling = false

// Playwright 浏览器模拟登录状态
const pwStatus = ref<PlaywrightStatus | null>(null)
const pwStatusLoading = ref(false)
const pwSubMode = ref<'manual' | 'qr' | 'password'>('qr')
const pwUname = ref('')
const pwPassword = ref('')
const pwShowPassword = ref(false)
const pw = reactive({
  key: '',
  mode: 'qr' as 'manual' | 'qr' | 'password',
  image: '',
  status: 'idle' as 'idle' | 'waiting' | 'confirmed' | 'expired' | 'canceled' | 'error',
  message: '',
})
let pwPollTimer: ReturnType<typeof setInterval> | null = null
let pwPolling = false

const isPassportBlocked = computed(() => /403|passport403|风控拦截/.test(`${error.value} ${qr.message} ${pw.message}`))

onMounted(async () => {
  try {
    const [me, accRes] = await Promise.all([
      $fetch<MeResponse>('/api/me').catch(() => ({ authenticated: false } as MeResponse)),
      $fetch<{ ok: boolean; accounts?: SavedAccountSummary[] }>('/api/accounts').catch(() => ({ ok: false, accounts: [] })),
    ])
    savedAccounts.value = accRes.accounts ?? []
    hasActiveSession.value = Boolean(me?.authenticated)
    if (me?.authenticated && !isAddAccount.value) {
      await navigateTo('/dashboard')
    }
  } catch {
    // 忽略，停在登录页
  }
})

onBeforeUnmount(() => {
  stopPoll()
  void cancelPlaywright(true)
})

function stopPoll() {
  if (pollTimer) {
    clearInterval(pollTimer)
    pollTimer = null
  }
  polling = false
}

function stopPwPoll() {
  if (pwPollTimer) {
    clearInterval(pwPollTimer)
    pwPollTimer = null
  }
  pwPolling = false
}

async function loadPlaywrightStatus() {
  if (pwStatus.value || pwStatusLoading.value) return
  pwStatusLoading.value = true
  try {
    const status = await $fetch<PlaywrightStatus>('/api/auth/playwright/status')
    pwStatus.value = status
    pwSubMode.value = status.hasDisplay ? 'manual' : 'qr'
  } catch {
    pwStatus.value = { available: false, browserInstalled: false, hasDisplay: false, reason: '无法查询 Playwright 状态' }
  } finally {
    pwStatusLoading.value = false
  }
}

function switchMode(next: 'cookie' | 'playwright' | 'password' | 'qr') {
  if (mode.value === next) return
  mode.value = next
  error.value = ''
  notice.value = ''
  stopPoll()
  if (next !== 'playwright' && pw.key && pw.status === 'waiting') {
    void cancelPlaywright(true)
  }
  if (next === 'qr' && !qr.image) void startQr()
  if (next === 'playwright') void loadPlaywrightStatus()
}

function accountDisplayName(acc: SavedAccountSummary): string {
  return acc.alias || acc.realname || acc.uname || `UID ${acc.uid}`
}

async function quickEnterAccount(acc: SavedAccountSummary) {
  if (switchingKey.value || busy.value) return
  switchingKey.value = acc.key
  error.value = ''
  try {
    const res = await $fetch<{ ok: boolean; message?: string }>('/api/accounts/switch', {
      method: 'POST',
      body: { key: acc.key },
    })
    if (!res.ok) {
      error.value = res.message ?? '切换账号失败'
      return
    }
    notice.value = `已切换至 ${accountDisplayName(acc)}，正在进入工作台…`
    await navigateTo('/dashboard')
  } catch (e) {
    error.value = e instanceof Error ? e.message : '切换账号失败'
  } finally {
    switchingKey.value = ''
  }
}

async function loginWithCookie() {
  if (busy.value) return
  error.value = ''
  if (!cookieInput.value.trim()) {
    error.value = '请先粘贴超星 Cookie（或 Copy as cURL / Cookie-Editor JSON）'
    return
  }
  busy.value = true
  try {
    const res = await $fetch<{ ok: boolean; message?: string; dgsx?: DgsxState }>('/api/auth/cookie', {
      method: 'POST',
      body: { cookie: cookieInput.value.trim() },
    })
    if (!res.ok) {
      error.value = res.message ?? 'Cookie 校验失败'
      return
    }
    notice.value = 'Cookie 验证通过，正在进入工作台…'
    await navigateTo('/dashboard')
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Cookie 登录请求失败'
  } finally {
    busy.value = false
  }
}

async function startPlaywright() {
  if (busy.value) return
  error.value = ''
  notice.value = ''

  if (pwSubMode.value === 'password') {
    if (!pwUname.value.trim() || !pwPassword.value) {
      error.value = '请输入学习通账号和密码'
      return
    }
  }

  await cancelPlaywright(true)
  busy.value = true
  pw.status = 'idle'
  pw.image = ''
  pw.message = ''

  try {
    const res = await $fetch<{
      ok: boolean
      key?: string
      mode?: 'manual' | 'qr' | 'password'
      status?: 'waiting' | 'confirmed' | 'error'
      image?: string
      message?: string
    }>('/api/auth/playwright/start', {
      method: 'POST',
      body:
        pwSubMode.value === 'password'
          ? { mode: 'password', uname: pwUname.value.trim(), password: pwPassword.value }
          : { mode: pwSubMode.value },
    })

    if (!res.ok) {
      pw.status = 'error'
      pw.message = res.message ?? '启动浏览器登录失败'
      return
    }

    if (res.status === 'confirmed') {
      pw.status = 'confirmed'
      notice.value = res.message ?? '浏览器登录成功，正在进入工作台…'
      await navigateTo('/dashboard')
      return
    }

    if (!res.key) {
      pw.status = 'error'
      pw.message = '未返回浏览器登录会话编号'
      return
    }

    pw.key = res.key
    pw.mode = res.mode ?? pwSubMode.value
    pw.image = res.image ?? ''
    pw.status = 'waiting'
    pw.message = res.message ?? '等待浏览器登录完成…'
    pwPollTimer = setInterval(() => void pollPlaywright(), 2000)
  } catch (e) {
    pw.status = 'error'
    pw.message = e instanceof Error ? e.message : '启动浏览器登录失败'
  } finally {
    busy.value = false
  }
}

async function pollPlaywright() {
  if (!pw.key || pwPolling) return
  pwPolling = true
  try {
    const res = await $fetch<{
      status: 'waiting' | 'confirmed' | 'expired' | 'canceled' | 'error'
      message?: string
      image?: string
    }>(`/api/auth/playwright/${pw.key}`)

    if (res.image && res.image !== pw.image) pw.image = res.image

    if (res.status === 'waiting') {
      pw.status = 'waiting'
      pw.message = res.message ?? '等待浏览器完成登录…'
      return
    }
    if (res.status === 'confirmed') {
      pw.status = 'confirmed'
      pw.message = res.message ?? '浏览器登录成功，Cookie 已写入本地，正在进入工作台…'
      notice.value = pw.message
      stopPwPoll()
      pw.key = ''
      await navigateTo('/dashboard')
      return
    }
    pw.status = res.status
    pw.message = res.message ?? '浏览器登录未完成'
    stopPwPoll()
    pw.key = ''
  } catch (e) {
    pw.status = 'error'
    pw.message = e instanceof Error ? e.message : '轮询浏览器状态失败'
    stopPwPoll()
  } finally {
    pwPolling = false
  }
}

async function cancelPlaywright(silent = false) {
  stopPwPoll()
  const key = pw.key
  pw.key = ''
  if (!key) return
  await $fetch(`/api/auth/playwright/${key}`, { method: 'DELETE' }).catch(() => null)
  if (!silent) {
    pw.status = 'canceled'
    pw.image = ''
    pw.message = '已关闭浏览器登录窗口'
  }
}

async function login() {
  if (busy.value) return
  error.value = ''
  if (!uname.value.trim() || !password.value) {
    error.value = '账号和密码都要填一下'
    return
  }
  busy.value = true
  try {
    const res = await $fetch<{ ok: boolean; message?: string; dgsx?: DgsxState }>('/api/auth/login', {
      method: 'POST',
      body: { uname: uname.value.trim(), password: password.value },
    })
    if (!res.ok) {
      error.value = res.message ?? '登录失败'
      return
    }
    notice.value = '登录成功，正在进入工作台…'
    await navigateTo('/dashboard')
  } catch (e) {
    error.value = e instanceof Error ? e.message : '登录请求失败'
  } finally {
    busy.value = false
  }
}

async function startQr() {
  stopPoll()
  busy.value = true
  error.value = ''
  try {
    const res = await $fetch<{ ok: boolean; key?: string; image?: string; message?: string }>('/api/auth/qr', {
      method: 'POST',
    })
    if (!res.ok || !res.key || !res.image) {
      qr.status = 'error'
      qr.message = res.message ?? '二维码获取失败'
      return
    }
    qr.key = res.key
    qr.image = res.image
    qr.status = 'waiting'
    qr.message = '打开学习通 App → 右上角扫一扫'
    qr.nickname = ''
    qr.photo = ''
    pollTimer = setInterval(() => void pollQr(), 2500)
  } catch (e) {
    qr.status = 'error'
    qr.message = e instanceof Error ? e.message : '二维码获取失败'
  } finally {
    busy.value = false
  }
}

async function pollQr() {
  if (!qr.key || polling) return
  polling = true
  try {
    const res = await $fetch<{
      status: 'waiting' | 'scanned' | 'confirmed' | 'expired' | 'canceled' | 'error'
      message?: string
      nickname?: string
      photo?: string
      image?: string
    }>(`/api/auth/qr/${qr.key}`)

    if (res.image && res.image !== qr.image) qr.image = res.image

    if (res.status === 'waiting') {
      qr.status = 'waiting'
      qr.message = res.message ?? '等待扫码…'
      return
    }
    if (res.status === 'scanned') {
      qr.status = 'scanned'
      qr.message = res.message ?? '已扫码，请在手机上确认登录'
      qr.nickname = res.nickname ?? ''
      qr.photo = res.photo ?? ''
      return
    }
    if (res.status === 'confirmed') {
      qr.status = 'confirmed'
      qr.message = '登录成功，正在进入工作台…'
      stopPoll()
      await navigateTo('/dashboard')
      return
    }
    if (res.status === 'expired' || res.status === 'canceled' || res.status === 'error') {
      qr.status = res.status
      qr.message = res.message ?? '二维码已失效'
      stopPoll()
    }
  } catch (e) {
    qr.status = 'error'
    qr.message = e instanceof Error ? e.message : '轮询失败'
    stopPoll()
  } finally {
    polling = false
  }
}
</script>

<template>
  <div class="auth-page">
    <header class="auth-header">
      <div class="brand">
        <span class="brand-mark">签</span>
        <div class="brand-text">
          <div class="brand-title">实习签到控制台</div>
          <div class="brand-sub">Internship Check-in Console</div>
        </div>
      </div>
      <div class="row" style="gap: 8px">
        <NuxtLink v-if="hasActiveSession" class="btn btn-sm btn-ghost" to="/dashboard">← 返回工作台</NuxtLink>
        <NuxtLink class="btn btn-sm btn-ghost desktop-only" to="/map-test">地图自检</NuxtLink>
        <ThemeToggle />
      </div>
    </header>

    <main class="auth-shell">
      <section class="auth-hero">
        <span class="auth-kicker">
          <span class="dot" />
          自托管多账号签到工作台
        </span>

        <h1>一个工作台，把<em>登录</em>、<em>多账号</em>与<em>自动签到</em>收进来。</h1>
        <p class="auth-lead">
          默认支持本地浏览器 Cookie / cURL 导入，跳过机房 IP 封禁；也内置 Playwright 真实浏览器登录、账号密码与扫码登录，多账号会话独立持久化、一键切换。
        </p>

        <ul class="auth-features">
          <li class="auth-feature">
            <span class="auth-feature-icon">01</span>
            <div>
              <div class="auth-feature-title">Cookie 导入与 Playwright 浏览器登录</div>
              <div class="auth-feature-desc">支持直接粘贴 F12 Copy as cURL 完整登录态，也支持 Playwright 模拟真实浏览器登录并将 Cookie 落盘。</div>
            </div>
          </li>
          <li class="auth-feature">
            <span class="auth-feature-icon">02</span>
            <div>
              <div class="auth-feature-title">多用户独立会话与一键切换</div>
              <div class="auth-feature-desc">添加新账号不会覆盖旧账号会话，各自独立维护岗位配置、自动签到调度与邮件通知。</div>
            </div>
          </li>
          <li class="auth-feature">
            <span class="auth-feature-icon">03</span>
            <div>
              <div class="auth-feature-title">精准地图选点与自动化</div>
              <div class="auth-feature-desc">高德标准/卫星底图、地址搜索与坐标换算，并支持每日定时随机自动签到与邮件回执。</div>
            </div>
          </li>
        </ul>
      </section>

      <section class="auth-card">
        <div class="auth-card-head">
          <div class="row-between">
            <div>
              <h2 class="auth-card-title">{{ isAddAccount ? '添加新账号' : '登录学习通' }}</h2>
              <p class="field-hint" style="margin-top: 3px">
                {{ isAddAccount ? '新账号将与现有会话并存，可随时一键切换' : '验证完成后自动进入实习签到工作台' }}
              </p>
            </div>
            <span v-if="isAddAccount" class="badge badge-blue">多账号</span>
          </div>

          <div class="segmented segmented-full" role="tablist" aria-label="登录方式">
            <button type="button" role="tab" :aria-selected="mode === 'cookie'" :class="{ active: mode === 'cookie' }" @click="switchMode('cookie')">
              Cookie
            </button>
            <button type="button" role="tab" :aria-selected="mode === 'playwright'" :class="{ active: mode === 'playwright' }" @click="switchMode('playwright')">
              浏览器
            </button>
            <button type="button" role="tab" :aria-selected="mode === 'password'" :class="{ active: mode === 'password' }" @click="switchMode('password')">
              账密
            </button>
            <button type="button" role="tab" :aria-selected="mode === 'qr'" :class="{ active: mode === 'qr' }" @click="switchMode('qr')">
              扫码
            </button>
          </div>
        </div>

        <!-- 已保存在服务端的会话列表：一键进入，无需重复登录 -->
        <div v-if="savedAccounts.length > 0" class="saved-accounts-box stack-sm">
          <div class="row-between">
            <span style="font-size: 12px; font-weight: 650; color: var(--text)">已保存账号（{{ savedAccounts.length }}）</span>
            <span class="muted" style="font-size: 11.5px">点击直接进入</span>
          </div>
          <div class="stack-sm">
            <button
              v-for="acc in savedAccounts"
              :key="acc.key"
              type="button"
              class="saved-account-chip"
              :disabled="Boolean(switchingKey)"
              @click="quickEnterAccount(acc)"
            >
              <img v-if="acc.photoUrl" :src="acc.photoUrl" alt="" class="user-avatar" />
              <span v-else class="user-avatar-fallback">{{ accountDisplayName(acc).slice(0, 1).toUpperCase() }}</span>
              <div class="account-meta">
                <div class="account-name-row">
                  <span class="account-name" style="font-size: 13px">{{ accountDisplayName(acc) }}</span>
                  <span v-if="acc.isCurrent" class="badge badge-blue" style="font-size: 10.5px; padding: 1px 6px">当前</span>
                  <span v-if="acc.dgsxEntered" class="badge badge-ok" style="font-size: 10.5px; padding: 1px 6px">实习已接入</span>
                </div>
                <span class="account-sub mono">UID {{ acc.uid }} · FID {{ acc.fid }}</span>
              </div>
              <span v-if="switchingKey === acc.key" class="spinner" />
              <span v-else class="muted" style="font-size: 12px; flex-shrink: 0">进入 →</span>
            </button>
          </div>
        </div>

        <div v-if="error" class="banner banner-error" style="margin-bottom: 14px">
          <span class="banner-content">{{ error }}</span>
          <button type="button" class="banner-close" aria-label="关闭提示" @click="error = ''">×</button>
        </div>
        <div v-if="isPassportBlocked && mode !== 'cookie'" class="banner banner-warn" style="margin-bottom: 14px">
          <span class="banner-content">
            当前服务器 IP 被超星登录网关（passport2）拦截，但业务域可正常访问。
            <button type="button" class="btn btn-sm" style="margin-top: 8px" @click="switchMode('cookie')">
              改用 Cookie 导入登录 →
            </button>
          </span>
        </div>
        <div v-if="notice" class="banner banner-ok" style="margin-bottom: 14px">
          <span class="banner-content">{{ notice }}</span>
        </div>

        <!-- 1. 默认：Cookie 导入 -->
        <form v-if="mode === 'cookie'" class="stack" @submit.prevent="loginWithCookie">
          <div class="field">
            <label for="cookie-import">超星 Cookie / Copy as cURL / JSON</label>
            <textarea
              id="cookie-import"
              v-model="cookieInput"
              class="textarea mono"
              rows="5"
              placeholder="直接粘贴浏览器 F12「复制为 cURL」、Request Headers 中的完整 Cookie，或 Cookie-Editor 导出的 JSON…"
            />
          </div>

          <button class="btn btn-primary btn-lg btn-block" type="submit" :disabled="busy">
            <span v-if="busy" class="spinner" />
            {{ busy ? '正在校验登录态…' : '导入 Cookie 并进入工作台' }}
          </button>

          <div
            class="stack-sm"
            style="padding: 10px 12px; border-radius: var(--radius-sm); background: var(--surface-2); border: 1px solid var(--border-soft); font-size: 12px; color: var(--text-2)"
          >
            <div style="font-weight: 650; color: var(--text)">如何获取完整 Cookie（推荐，默认方式）</div>
            <div>
              1. 在本地电脑浏览器打开
              <a href="https://www.chaoxing.com/" target="_blank" rel="noopener noreferrer">www.chaoxing.com</a>
              并登录学习通。
            </div>
            <div>
              2. 按 <code>F12</code> 打开开发者工具 → 切到 <code>Network</code>（网络）→ 刷新页面，点击 <code>user-info</code>（或任意 <code>www.chaoxing.com</code> 请求）。
            </div>
            <div>
              3. 右键该请求 → <strong>Copy → Copy as cURL (bash)</strong>，整段粘贴到上方即可（完整包含 <code>HttpOnly</code> Cookie，绕开服务器 <code>passport2</code> 封禁）。
            </div>
          </div>
        </form>

        <!-- 2. Playwright 真实浏览器模拟登录 -->
        <div v-else-if="mode === 'playwright'" class="stack">
          <div class="row-between" style="font-size: 12px">
            <span class="dim">Playwright Chromium 环境</span>
            <span v-if="pwStatusLoading" class="row muted"><span class="spinner" /> 检测中…</span>
            <span v-else-if="pwStatus?.browserInstalled" class="badge badge-ok">
              <span class="dot dot-live" /> 已就绪{{ pwStatus.hasDisplay ? '（支持弹窗）' : '（无头模式）' }}
            </span>
            <span v-else class="badge badge-warn">未安装内核</span>
          </div>

          <div v-if="pwStatus && !pwStatus.browserInstalled" class="banner banner-warn">
            <span class="banner-content">
              {{ pwStatus.reason || '未检测到 Chromium 内核，请在服务器执行 pnpm playwright:install 后重试。' }}
            </span>
          </div>

          <div class="segmented segmented-full" role="tablist" aria-label="浏览器登录模式">
            <button
              type="button"
              role="tab"
              :aria-selected="pwSubMode === 'manual'"
              :class="{ active: pwSubMode === 'manual' }"
              :disabled="Boolean(pwStatus && !pwStatus.hasDisplay)"
              :title="pwStatus && !pwStatus.hasDisplay ? '无桌面环境的 Linux 服务器不支持弹出可见窗口' : '在本机弹出真实浏览器手动完成登录'"
              @click="pwSubMode = 'manual'"
            >
              弹出窗口手动
            </button>
            <button
              type="button"
              role="tab"
              :aria-selected="pwSubMode === 'qr'"
              :class="{ active: pwSubMode === 'qr' }"
              @click="pwSubMode = 'qr'"
            >
              浏览器扫码
            </button>
            <button
              type="button"
              role="tab"
              :aria-selected="pwSubMode === 'password'"
              :class="{ active: pwSubMode === 'password' }"
              @click="pwSubMode = 'password'"
            >
              浏览器账密
            </button>
          </div>

          <form v-if="pwSubMode === 'password'" class="stack" @submit.prevent="startPlaywright">
            <div class="field">
              <label for="pw-uname">手机号 / 学习通账号</label>
              <input id="pw-uname" v-model="pwUname" class="input" autocomplete="username" placeholder="例如 138xxxx 或学号" />
            </div>
            <div class="field">
              <label for="pw-password">密码</label>
              <div class="input-wrap">
                <input
                  id="pw-password"
                  v-model="pwPassword"
                  class="input"
                  :type="pwShowPassword ? 'text' : 'password'"
                  autocomplete="current-password"
                  placeholder="学习通登录密码"
                />
                <button type="button" class="input-action" @click="pwShowPassword = !pwShowPassword">
                  {{ pwShowPassword ? '隐藏' : '显示' }}
                </button>
              </div>
            </div>
            <button class="btn btn-primary btn-lg btn-block" type="submit" :disabled="busy || Boolean(pwStatus && !pwStatus.browserInstalled)">
              <span v-if="busy" class="spinner" />
              {{ busy ? '浏览器登录中…' : '用 Playwright 浏览器登录' }}
            </button>
          </form>

          <div v-else class="stack">
            <div v-if="pwSubMode === 'qr' && (pw.image || pw.status === 'waiting')" class="qr-wrap">
              <div v-if="pw.image" class="qr-frame">
                <img :src="pw.image" alt="Playwright 浏览器二维码" />
              </div>
              <div v-else class="stack-sm" style="align-items: center; color: var(--muted)">
                <span class="spinner" />
                <span style="font-size: 12.5px">正在启动浏览器截取二维码…</span>
              </div>
            </div>

            <div
              v-if="pw.message"
              class="banner"
              :class="{
                'banner-info': pw.status === 'waiting',
                'banner-ok': pw.status === 'confirmed',
                'banner-warn': pw.status === 'expired' || pw.status === 'canceled',
                'banner-error': pw.status === 'error',
              }"
            >
              <span class="banner-content">{{ pw.message }}</span>
            </div>

            <div class="row" style="gap: 8px">
              <button
                type="button"
                class="btn btn-primary btn-lg grow"
                :disabled="busy || Boolean(pwStatus && !pwStatus.browserInstalled)"
                @click="startPlaywright"
              >
                <span v-if="busy" class="spinner" />
                {{
                  busy
                    ? '正在启动浏览器…'
                    : pwSubMode === 'manual'
                      ? pw.status === 'waiting'
                        ? '重新打开浏览器窗口'
                        : '打开浏览器手动登录'
                      : pw.image
                        ? '重新截取二维码'
                        : '启动浏览器获取二维码'
                }}
              </button>
              <button v-if="pw.status === 'waiting' && pw.key" type="button" class="btn btn-lg" @click="cancelPlaywright(false)">
                取消
              </button>
            </div>
          </div>

          <p class="field-hint">
            参考真实浏览器流程完成登录后，会自动提取全部 <code>*.chaoxing.com</code> Cookie 写入本地 <code>.data/playwright/</code> 与会话池；若服务器出口 IP 仍被超星封禁，请先使用默认「Cookie」导入。
          </p>
        </div>

        <!-- 3. 直连账号密码 -->
        <form v-else-if="mode === 'password'" class="stack" @submit.prevent="login">
          <div class="field">
            <label for="uname">手机号 / 学习通账号</label>
            <input
              id="uname"
              v-model="uname"
              class="input"
              autocomplete="username"
              inputmode="text"
              placeholder="例如 138xxxx 或学号"
            />
          </div>

          <div class="field">
            <label for="password">密码</label>
            <div class="input-wrap">
              <input
                id="password"
                v-model="password"
                class="input"
                :type="showPassword ? 'text' : 'password'"
                autocomplete="current-password"
                placeholder="学习通登录密码"
              />
              <button
                type="button"
                class="input-action"
                :title="showPassword ? '隐藏密码' : '显示密码'"
                :aria-label="showPassword ? '隐藏密码' : '显示密码'"
                @click="showPassword = !showPassword"
              >
                <svg v-if="showPassword" class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M9.88 9.88a3 3 0 1 0 4.24 4.24" />
                  <path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68" />
                  <path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61" />
                  <line x1="2" x2="22" y1="2" y2="22" />
                </svg>
                <svg v-else class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z" />
                  <circle cx="12" cy="12" r="3" />
                </svg>
              </button>
            </div>
          </div>

          <button class="btn btn-primary btn-lg btn-block" type="submit" :disabled="busy" style="margin-top: 6px">
            <span v-if="busy" class="spinner" />
            {{ busy ? '正在登录…' : '登录并进入工作台' }}
          </button>

          <p class="field-hint">
            账号密码仅在自托管服务端内存中用于换取会话 Cookie，不落库、不外发。
          </p>
        </form>

        <!-- 4. 直连扫码 -->
        <div v-else class="stack">
          <div class="qr-wrap">
            <div v-if="qr.image" class="qr-frame">
              <img :src="qr.image" alt="学习通登录二维码" />
            </div>
            <div v-else class="stack-sm" style="align-items: center; color: var(--muted)">
              <span class="spinner" />
              <span style="font-size: 12.5px">正在生成二维码…</span>
            </div>
          </div>

          <div v-if="qr.status === 'scanned' && qr.nickname" class="qr-user">
            <img v-if="qr.photo" :src="qr.photo" alt="" />
            <div class="grow">
              <div style="font-weight: 650; font-size: 13.5px">{{ qr.nickname }}</div>
              <div class="muted" style="font-size: 12px">已扫码，请在手机端点「确认登录」</div>
            </div>
          </div>

          <div
            class="banner"
            :class="{
              'banner-info': qr.status === 'waiting' || qr.status === 'scanned' || qr.status === 'idle',
              'banner-ok': qr.status === 'confirmed',
              'banner-warn': qr.status === 'expired' || qr.status === 'canceled',
              'banner-error': qr.status === 'error',
            }"
          >
            <span class="banner-content">{{ qr.message || '等待扫码…' }}</span>
          </div>

          <button class="btn btn-block" type="button" :disabled="busy" @click="startQr">
            {{ qr.image ? '换一张二维码' : '重新获取二维码' }}
          </button>
          <p class="field-hint">
            二维码由官方 passport 服务端签发，扫码后请在学习通 App 中确认登录。
          </p>
        </div>
      </section>
    </main>
  </div>
</template>
