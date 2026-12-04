<script setup lang="ts">
import type { MeResponse } from '../../shared/types'

useHead({ title: '实习签到控制台' })

onMounted(async () => {
  try {
    const me = await $fetch<MeResponse>('/api/me')
    await navigateTo(me?.authenticated ? '/dashboard' : '/login', { replace: true })
  } catch {
    await navigateTo('/login', { replace: true })
  }
})
</script>

<template>
  <main class="splash-page">
    <div class="splash-card">
      <span class="brand-mark">签</span>
      <div class="row" style="gap: 8px">
        <span class="spinner" />
        <span class="dim" style="font-size: 13.5px; font-weight: 550">正在检查登录状态…</span>
      </div>
    </div>
  </main>
</template>
