export type ThemeMode = 'light' | 'dark'

const STORAGE_KEY = 'dgsx-console-theme'

function resolveInitialTheme(): ThemeMode {
  if (typeof window === 'undefined') return 'light'
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY)
    if (saved === 'light' || saved === 'dark') return saved
  } catch {
    // 忽略隐私模式 storage 异常
  }
  if (window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
    return 'dark'
  }
  return 'light'
}

function applyThemeToDom(mode: ThemeMode) {
  if (typeof document === 'undefined') return
  document.documentElement.dataset.theme = mode
  const meta = document.querySelector('meta[name="theme-color"]')
  if (meta) {
    meta.setAttribute('content', mode === 'dark' ? '#0c1015' : '#f3f2ee')
  }
}

export function useTheme() {
  const theme = useState<ThemeMode>('dgsx-theme', () => resolveInitialTheme())

  function initTheme() {
    const initial = resolveInitialTheme()
    theme.value = initial
    applyThemeToDom(initial)
  }

  function setTheme(next: ThemeMode) {
    theme.value = next
    applyThemeToDom(next)
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(STORAGE_KEY, next)
      } catch {
        // 忽略
      }
    }
  }

  function toggleTheme() {
    setTheme(theme.value === 'dark' ? 'light' : 'dark')
  }

  return {
    theme,
    initTheme,
    setTheme,
    toggleTheme,
  }
}
