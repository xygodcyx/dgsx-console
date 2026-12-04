import { runAutoSignTick } from '../utils/auto-sign'

export default defineNitroPlugin(() => {
  const holder = globalThis as typeof globalThis & { __dgsxAutoSignTimer?: NodeJS.Timeout }
  if (holder.__dgsxAutoSignTimer) return

  const timer = setInterval(() => {
    runAutoSignTick().catch((err) => console.error('[auto-sign] tick failed', err))
  }, 20_000)
  timer.unref?.()
  holder.__dgsxAutoSignTimer = timer
  console.log('[auto-sign] scheduler started (window 08:30–09:00 Asia/Shanghai)')
})
