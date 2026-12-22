#!/usr/bin/env bash
set -euo pipefail

# 万象工坊 Linux 一键拉取更新部署脚本（不动 .env 与 data 配置）
# 用法：
#   ./deploy.sh                  # 拉取 main 分支并重建重启容器
#   ./deploy.sh --branch dev     # 指定分支
#   ./deploy.sh --no-cache       # 强制无缓存重建镜像
#   ./deploy.sh --skip-pull      # 跳过 git pull 直接重建部署

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

BRANCH="main"
NO_CACHE=""
SKIP_PULL=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    -b|--branch)
      BRANCH="${2:-main}"
      shift 2
      ;;
    --no-cache)
      NO_CACHE="--no-cache"
      shift
      ;;
    --skip-pull)
      SKIP_PULL=1
      shift
      ;;
    -h|--help)
      sed -n '4,9p' "$0"
      exit 0
      ;;
    *)
      echo "未知参数: $1" >&2
      exit 1
      ;;
  esac
done

GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
NC='\033[0m'
info()  { echo -e "${GREEN}[deploy]${NC} $*"; }
warn()  { echo -e "${YELLOW}[deploy]${NC} $*"; }
error() { echo -e "${RED}[deploy]${NC} $*" >&2; }

if docker compose version >/dev/null 2>&1; then
  COMPOSE=(docker compose)
elif command -v docker-compose >/dev/null 2>&1; then
  COMPOSE=(docker-compose)
else
  error "未检测到 docker compose，请先安装 Docker 与 Compose 插件。"
  exit 1
fi

# 1. 拉取最新代码
if [[ "$SKIP_PULL" -eq 0 ]]; then
  info "拉取最新代码（分支: $BRANCH）..."
  git fetch origin "$BRANCH"
  CURRENT_BRANCH="$(git rev-parse --abbrev-ref HEAD)"
  if [[ "$CURRENT_BRANCH" != "$BRANCH" ]]; then
    git checkout "$BRANCH"
  fi
  git pull --ff-only origin "$BRANCH"
  info "当前版本: $(git log -1 --oneline)"
else
  info "已跳过 git pull。"
fi

# 2. 构建镜像并重建启动容器
info "构建 Docker 镜像${NO_CACHE:+（无缓存）}..."
"${COMPOSE[@]}" build $NO_CACHE

info "启动 / 更新容器..."
"${COMPOSE[@]}" up -d --remove-orphans

# 3. 读取端口做健康检查（只读，不修改 .env）
PORT="8787"
if [[ -f .env ]]; then
  ENV_PORT="$(grep -E '^[[:space:]]*PORT=' .env | tail -n 1 | cut -d'=' -f2- | tr -d '[:space:]"'\''' || true)"
  [[ -n "$ENV_PORT" ]] && PORT="$ENV_PORT"
fi

info "等待服务就绪（http://127.0.0.1:${PORT}/api/health）..."
HEALTH_OK=0
HEALTH_BODY=""
for _ in $(seq 1 30); do
  if HEALTH_BODY="$(curl -fsS --max-time 2 "http://127.0.0.1:${PORT}/api/health" 2>/dev/null)"; then
    HEALTH_OK=1
    break
  fi
  sleep 1
done

if [[ "$HEALTH_OK" -eq 1 ]]; then
  info "部署成功！健康检查：${HEALTH_BODY}"
else
  error "等待 30 秒后健康检查仍未通过，最近日志如下："
  "${COMPOSE[@]}" logs --tail=50
  exit 1
fi

docker image prune -f >/dev/null 2>&1 || true
"${COMPOSE[@]}" ps
