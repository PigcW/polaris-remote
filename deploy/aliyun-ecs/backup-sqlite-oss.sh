#!/usr/bin/env bash
# 每日 SQLite 在线热备到阿里云 OSS：
# - 对 WAL 模式的 polaris.sqlite 执行 VACUUM INTO 一致性快照 + PRAGMA integrity_check
# - gzip 压缩后以 private ACL 上传至 OSS，并清理超出 BACKUP_KEEP_DAYS 的历史备份（至少保留最新 3 份）
# - 未配置 OSS 时立刻报错退出；优先使用宿主机 Node 22+，缺失时自动借用 easyremote-relay 容器镜像执行
set -euo pipefail

APP_DIR="${EASYREMOTE_APP_DIR:-/opt/easyremote}"
ENV_FILE="${EASYREMOTE_ENV_FILE:-$APP_DIR/.env}"
DB_PATH="${EASYREMOTE_DB_PATH:-$APP_DIR/data/polaris.sqlite}"
SCRIPT_REL="scripts/backup-sqlite-oss.mjs"

run_backup() {
  if command -v node >/dev/null 2>&1; then
    local major
    major="$(node -p "Number(process.versions.node.split('.')[0])" 2>/dev/null || echo 0)"
    if [ "$major" -ge 22 ]; then
      node "$APP_DIR/$SCRIPT_REL" --db "$DB_PATH" --env-file "$ENV_FILE"
      return $?
    fi
  fi

  local relay_img
  relay_img="$(docker inspect -f '{{.Config.Image}}' easyremote-relay 2>/dev/null || true)"
  if [ -z "$relay_img" ]; then
    relay_img="node:22-alpine"
  fi
  docker run --rm --entrypoint node \
    -v "$APP_DIR:$APP_DIR" \
    "$relay_img" \
    "$APP_DIR/$SCRIPT_REL" --db "$DB_PATH" --env-file "$ENV_FILE"
}

out="$(run_backup)"
echo "$(date '+%F %T') $out"
case "$out" in
  *'"oss":true'*) ;;
  *) echo "备份未上传至 OSS，请检查 $ENV_FILE 中的 OSS_* 配置" >&2; exit 1 ;;
esac
