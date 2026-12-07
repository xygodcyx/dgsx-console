const fs = require('node:fs')
const path = require('node:path')

/**
 * 读取项目根目录 .env（不依赖第三方包）。
 * 优先级：显式传入的环境变量（如 PORT=4000 pm2 ...） > .env > 默认值
 */
function loadDotEnv(filePath) {
  const result = {}
  if (!fs.existsSync(filePath)) return result
  const raw = fs.readFileSync(filePath, 'utf8')
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const eq = trimmed.indexOf('=')
    if (eq <= 0) continue
    const key = trimmed.slice(0, eq).trim()
    if (!key) continue
    let val = trimmed.slice(eq + 1).trim()
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1)
    }
    result[key] = val
  }
  return result
}

const fileEnv = loadDotEnv(path.resolve(__dirname, '.env'))

// 允许命令行环境变量覆盖 .env 中的应用配置（不把无关 shell 变量写入 PM2 配置）
const OVERRIDABLE_KEYS = [
  'PM2_APP_NAME',
  'HOST',
  'PORT',
  'NITRO_HOST',
  'NITRO_PORT',
  'NUXT_SESSION_TTL_DAYS',
  'UPSTREAM_PROXY',
  'HTTPS_PROXY',
  'HTTP_PROXY',
  'NO_PROXY',
  'UPSTREAM_CLIENT_IP',
  'PLAYWRIGHT_HEADLESS',
  'PLAYWRIGHT_EXECUTABLE_PATH',
  'MAIL_PROVIDER',
  'MAIL_HOST',
  'MAIL_PORT',
  'MAIL_SECURE',
  'MAIL_USER',
  'MAIL_PASS',
  'MAIL_FROM_NAME',
]

const appEnv = { ...fileEnv }
for (const key of OVERRIDABLE_KEYS) {
  if (process.env[key] !== undefined && process.env[key] !== '') {
    appEnv[key] = process.env[key]
  }
}

const APP_NAME = appEnv.PM2_APP_NAME || 'dgsx-console'
const HOST = appEnv.HOST || appEnv.NITRO_HOST || '0.0.0.0'
const PORT = String(appEnv.PORT || appEnv.NITRO_PORT || '3000')

module.exports = {
  apps: [
    {
      name: APP_NAME,
      cwd: __dirname,
      script: '.output/server/index.mjs',
      // 必须保持单实例 fork 模式：
      // 1) 服务内包含每日自动签到定时任务（server/plugins/auto-sign.ts）
      // 2) 会话与账号配置存储在本地 .data/*.json 并带内存缓存，多实例会导致重复签到和文件写冲突
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      watch: false,
      max_memory_restart: '512M',
      min_uptime: '10s',
      max_restarts: 10,
      kill_timeout: 5000,
      time: true,
      merge_logs: true,
      out_file: path.resolve(__dirname, 'logs/pm2-out.log'),
      error_file: path.resolve(__dirname, 'logs/pm2-error.log'),
      env: {
        ...appEnv,
        NODE_ENV: 'production',
        HOST,
        PORT,
      },
    },
  ],
}
