#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
if [ ! -f .env ]; then
  echo "请先复制 .env.example 为 .env 并填写 EASYREMOTE_DOMAIN 与密钥"
  exit 1
fi
docker compose --env-file .env up -d --build
echo "EasyRemote 阿里云 ECS 专线与 Coturn TURN 已启动！"
