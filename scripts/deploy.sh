#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# dgsx-console 自动拉取、构建并由 PM2 启动/重启脚本
#
# 用法：
#   ./scripts/deploy.sh                 # 使用 .env 中的 PORT（未设置则默认 3000）
#   PORT=4000 ./scripts/deploy.sh       # 临时覆盖监听端口
#   GIT_BRANCH=main ./scripts/deploy.sh # 指定拉取分支
#   ./scripts/deploy.sh --skip-pull     # 跳过 git pull，仅构建并重启 PM2
#   ./scripts/deploy.sh --skip-install  # 跳过依赖安装
# ==============================================================================

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
cd "$ROOT_DIR"

SKIP_PULL=0
SKIP_INSTALL=0

for arg in "$@"; do
  case "$arg" in
    --skip-pull) SKIP_PULL=1 ;;
    --skip-install) SKIP_INSTALL=1 ;;
    -h|--help)
      sed -n '4,14p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "未知参数: $arg（可用 --skip-pull、--skip-install、--help）" >&2
      exit 1
      ;;
  esac
done

# 兼容非交互式 shell（如 cron / webhook）下的 nvm 路径
if ! command -v pnpm >/dev/null 2>&1 || ! command -v pm2 >/dev/null 2>&1; then
  export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
  if [ -s "$NVM_DIR/nvm.sh" ]; then
    # shellcheck disable=SC1091
    . "$NVM_DIR/nvm.sh"
  fi
fi

# 安全加载 .env（不执行其中的任意命令，也不覆盖命令行已显式传入的变量）
load_dotenv() {
  local env_file="$1"
  [ -f "$env_file" ] || return 0
  while IFS= read -r line || [ -n "$line" ]; do
    line="${line%$'\r'}"
    # 跳过空行与注释
    [[ "$line" =~ ^[[:space:]]*$ || "$line" =~ ^[[:space:]]*# ]] && continue
    if [[ "$line" =~ ^[[:space:]]*([A-Za-z_][A-Za-z0-9_]*)=(.*)$ ]]; then
      local key="${BASH_REMATCH[1]}"
      local val="${BASH_REMATCH[2]}"
      # 去掉首尾空白与成对引号
      val="${val#"${val%%[![:space:]]*}"}"
      val="${val%"${val##*[![:space:]]}"}"
      if [[ "$val" =~ ^\"(.*)\"$ ]] || [[ "$val" =~ ^\'(.*)\'$ ]]; then
        val="${BASH_REMATCH[1]}"
      fi
      # 仅在当前环境变量未设置时生效
      if [ -z "${!key+x}" ]; then
        export "${key}=${val}"
      fi
    fi
  done < "$env_file"
}

load_dotenv "${ROOT_DIR}/.env"

GIT_REMOTE="${GIT_REMOTE:-origin}"
GIT_BRANCH="${GIT_BRANCH:-$(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo main)}"
if [ "$GIT_BRANCH" = "HEAD" ] || [ -z "$GIT_BRANCH" ]; then
  GIT_BRANCH="main"
fi

APP_NAME="${PM2_APP_NAME:-dgsx-console}"
HOST="${HOST:-${NITRO_HOST:-0.0.0.0}}"
PORT="${PORT:-${NITRO_PORT:-3000}}"
export PM2_APP_NAME="$APP_NAME"
export HOST
export PORT

require_cmd() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "[ERROR] 未找到命令：$1，请先安装后再运行。" >&2
    exit 1
  fi
}

require_cmd git
require_cmd pnpm
require_cmd pm2

echo "=========================================="
echo " 部署应用: ${APP_NAME}"
echo " 仓库目录: ${ROOT_DIR}"
echo " 拉取目标: ${GIT_REMOTE}/${GIT_BRANCH}"
echo " 监听地址: http://${HOST}:${PORT}"
echo "=========================================="

# 1. 拉取远端最新代码
if [ "$SKIP_PULL" -eq 0 ]; then
  echo "[1/4] 拉取远端最新代码 (${GIT_REMOTE}/${GIT_BRANCH})..."
  if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
    echo "[ERROR] 检测到未提交的本地修改，已终止拉取。请先 commit / stash 或使用 --skip-pull。" >&2
    git status --short
    exit 1
  fi
  git fetch "$GIT_REMOTE" "$GIT_BRANCH"
  git pull --ff-only "$GIT_REMOTE" "$GIT_BRANCH"
else
  echo "[1/4] 已跳过 git pull (--skip-pull)"
fi

# 2. 安装依赖
if [ "$SKIP_INSTALL" -eq 0 ]; then
  echo "[2/4] 安装依赖..."
  if [ -f "pnpm-lock.yaml" ]; then
    pnpm install --frozen-lockfile
  else
    pnpm install
  fi
else
  echo "[2/4] 已跳过依赖安装 (--skip-install)"
fi

# 3. 编译生产产物
echo "[3/4] 编译 Nuxt 生产产物..."
pnpm build

# 4. 使用 PM2 启动或平滑重启（同步最新环境变量与 PORT）
echo "[4/4] 启动 / 重启 PM2 服务 (${APP_NAME})..."
mkdir -p "${ROOT_DIR}/logs"
pm2 startOrRestart "${ROOT_DIR}/ecosystem.config.cjs" --update-env
pm2 save >/dev/null 2>&1 || true

echo ""
echo "部署完成！当前服务状态："
pm2 status "$APP_NAME"
echo ""
echo "查看实时日志：pm2 logs ${APP_NAME}"
