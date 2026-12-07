<script setup lang="ts">
import type { DgsxState, MeResponse } from '../../shared/types'

useHead({ title: '登录 · 实习签到控制台' })

const mode = ref<'password' | 'qr' | 'cookie'>('password')
const uname = ref('')
const password = ref('')
const cookieInput = ref('')
const showPassword = ref(false)
const busy = ref(false)
const error = ref('')
const notice = ref('')

const isPassportBlocked = computed(() => /403|passport403|风控拦截/.test(`${error.value} ${qr.message}`))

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

onMounted(async () => {
  try {
    const me = await $fetch<MeResponse>('/api/me')
    if (me?.authenticated) await navigateTo('/dashboard')
  } catch {
    // 忽略，停在登录页
  }
})

onBeforeUnmount(stopPoll)

function stopPoll() {
  if (pollTimer) {
    clearInterval(pollTimer)
    pollTimer = null
  }
  polling = false
}

function switchMode(next: 'password' | 'qr' | 'cookie') {
  if (mode.value === next) return
  mode.value = next
  error.value = ''
  notice.value = ''
  stopPoll()
  if (next === 'qr' && !qr.image) void startQr()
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
        <NuxtLink class="btn btn-sm btn-ghost desktop-only" to="/map-test">地图自检</NuxtLink>
        <ThemeToggle />
      </div>
    </header>

    <main class="auth-shell">
      <section class="auth-hero">
        <span class="auth-kicker">
          <span class="dot" />
          自托管全栈签到工作台
        </span>

        <h1>一个工作台，把<em>登录</em>、<em>选点</em>与<em>自动签到</em>收进来。</h1>
        <p class="auth-lead">
          支持学习通账号密码与 App 扫码登录，自动接入实习实训系统并读取岗位任务；地图自由选点、合规坐标生成、定时自动签到与结果邮件通知一站完成。
        </p>

        <ul class="auth-features">
          <li class="auth-feature">
            <span class="auth-feature-icon">01</span>
            <div>
              <div class="auth-feature-title">与官方一致的登录链路</div>
              <div class="auth-feature-desc">账号密码在服务端 AES 加密提交，不落库；扫码状态实时轮询，过期可一键刷新。</div>
            </div>
          </li>
          <li class="auth-feature">
            <span class="auth-feature-icon">02</span>
            <div>
              <div class="auth-feature-title">免登接入实习实训系统</div>
              <div class="auth-feature-desc">通过应用中心自动获取免登入口，免去手动复制票据，多任务自由切换。</div>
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
          <div>
            <h2 class="auth-card-title">登录学习通</h2>
            <p class="field-hint" style="margin-top: 3px">验证完成后自动进入实习签到工作台</p>
          </div>
          <div class="segmented segmented-full" role="tablist" aria-label="登录方式">
            <button type="button" role="tab" :aria-selected="mode === 'password'" :class="{ active: mode === 'password' }" @click="switchMode('password')">
              账号密码
            </button>
            <button type="button" role="tab" :aria-selected="mode === 'qr'" :class="{ active: mode === 'qr' }" @click="switchMode('qr')">
              扫码登录
            </button>
            <button type="button" role="tab" :aria-selected="mode === 'cookie'" :class="{ active: mode === 'cookie' }" @click="switchMode('cookie')">
              Cookie 导入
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

        <form v-if="mode === 'password'" class="stack" @submit.prevent="login">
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

        <div v-else-if="mode === 'qr'" class="stack">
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

        <form v-else class="stack" @submit.prevent="loginWithCookie">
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
            <div style="font-weight: 650; color: var(--text)">如何获取完整 Cookie（推荐，10 秒搞定）</div>
            <div>
              1. 在本地电脑浏览器打开
              <a href="https://www.chaoxing.com/" target="_blank" rel="noopener noreferrer">www.chaoxing.com</a>
              并登录学习通。
            </div>
            <div>
              2. 按 <code>F12</code> 打开开发者工具 → 切到 <code>Network</code>（网络）→ 刷新页面，点击 <code>user-info</code>（或任意 <code>www.chaoxing.com</code> 请求）。
            </div>
            <div>
              3. 右键该请求 → <strong>Copy → Copy as cURL (bash)</strong>，直接整段粘贴到上方即可（会自动提取包含 <code>HttpOnly</code> 在内的完整 Cookie，跳过被封的登录网关）。
            </div>
          </div>
        </form>
      </section>
    </main>
  </div>
</template>
