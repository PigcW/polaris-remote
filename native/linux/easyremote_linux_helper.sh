#!/usr/bin/env bash
# EasyRemote Linux X11/Wayland Input & Display Helper
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec python3 -u "${SCRIPT_DIR}/easyremote_linux_runtime.py" "$@"
