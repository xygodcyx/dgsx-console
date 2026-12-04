<script setup lang="ts">
// 开发辅助页：不登录也能验证地图底图、标记与坐标转换是否正常。
useHead({ title: '地图自检 · 实习签到控制台' })

const lng = ref(117.977321)
const lat = ref(28.42424)
const workLng = ref(117.977321)
const workLat = ref(28.42424)

function onUpdate(p: { lng: number; lat: number }) {
  lng.value = Number(p.lng.toFixed(6))
  lat.value = Number(p.lat.toFixed(6))
}
</script>

<template>
  <div>
    <header class="topbar">
      <div class="topbar-inner">
        <div class="topbar-left">
          <div class="brand">
            <span class="brand-mark">图</span>
            <div class="brand-text">
              <div class="brand-title">地图自检</div>
              <div class="brand-sub">高德瓦片 · GCJ-02 ↔ WGS-84</div>
            </div>
          </div>
        </div>
        <div class="topbar-right">
          <ThemeToggle />
          <NuxtLink class="btn btn-sm btn-primary" to="/login">去登录</NuxtLink>
        </div>
      </div>
    </header>

    <main class="page page-narrow no-bottom-nav">
      <section class="card">
        <div class="card-head">
          <div class="card-title-group">
            <h1 class="card-title">高德底图与坐标纠偏验证</h1>
            <p class="card-desc">点击地图或拖拽标记点，实时检查 WGS-84 坐标回传与围栏渲染。</p>
          </div>
          <span class="badge badge-ok">免登录模式</span>
        </div>
        <div class="card-body stack">
          <ClientOnly>
            <MapPicker
              :lng="lng"
              :lat="lat"
              :work-lng="workLng"
              :work-lat="workLat"
              :allow-offset="2000"
              @update="onUpdate"
            />
            <template #fallback>
              <div class="map-shell" style="display: grid; place-items: center">
                <span class="row muted"><span class="spinner" /> 地图加载中…</span>
              </div>
            </template>
          </ClientOnly>
          <div class="subcard">
            <dl class="kv">
              <dt>当前选点 (WGS-84)</dt>
              <dd class="mono">{{ lng }}, {{ lat }}</dd>
              <dt>岗位参考点</dt>
              <dd class="mono">{{ workLng }}, {{ workLat }}（半径 2000 米）</dd>
            </dl>
          </div>
        </div>
      </section>
    </main>
  </div>
</template>
