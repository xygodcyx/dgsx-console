export default defineNuxtConfig({
  compatibilityDate: '2025-07-15',
  ssr: false,
  devtools: { enabled: false },
  css: ['~/assets/css/main.css'],
  app: {
    head: {
      title: '实习签到控制台',
      htmlAttrs: { lang: 'zh-CN' },
      meta: [
        { name: 'viewport', content: 'width=device-width, initial-scale=1, viewport-fit=cover' },
        { name: 'color-scheme', content: 'light dark' },
        { name: 'theme-color', content: '#f3f2ee' },
        { name: 'description', content: '超星实习签到管理台（个人使用）' },
      ],
      link: [
        { rel: 'icon', href: '/favicon.ico', sizes: '32x32' },
        { rel: 'icon', type: 'image/svg+xml', href: '/favicon.svg' },
        { rel: 'apple-touch-icon', sizes: '180x180', href: '/apple-touch-icon.png' },
      ],
    },
  },
  nitro: {
    // 单个浏览器会话对应一个服务端会话，无需额外 CORS 配置
    routeRules: {},
    rollupConfig: {
      // playwright 按需动态加载，避免打包进 Nitro bundle
      external: ['playwright', 'playwright-core'],
    },
  },
  runtimeConfig: {
    sessionTtlDays: 7,
  },
})
