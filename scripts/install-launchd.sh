#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
AGENT_PLIST="$HOME/Library/LaunchAgents/com.easyremote.agent.plist"
NODE_BIN="$(command -v node || echo /opt/homebrew/bin/node)"
ACTION="${1:-install}"

if [ "$ACTION" = "uninstall" ]; then
  launchctl bootout "gui/$(id -u)/com.easyremote.agent" 2>/dev/null || true
  rm -f "$AGENT_PLIST"
  echo "已卸载 LaunchAgent: $AGENT_PLIST"
  exit 0
fi

mkdir -p "$HOME/Library/LaunchAgents" "$HOME/.easyremote/logs"
cat > "$AGENT_PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.easyremote.agent</string>
  <key>ProgramArguments</key>
  <array>
    <string>${NODE_BIN}</string>
    <string>${ROOT_DIR}/runtime/service.mjs</string>
    <string>--spawn-host</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${ROOT_DIR}</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>5</integer>
  <key>StandardOutPath</key>
  <string>${HOME}/.easyremote/logs/launchd-agent.out.log</string>
  <key>StandardErrorPath</key>
  <string>${HOME}/.easyremote/logs/launchd-agent.err.log</string>
</dict>
</plist>
PLIST

launchctl bootout "gui/$(id -u)/com.easyremote.agent" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$AGENT_PLIST"
echo "已安装并激活自启后台服务：com.easyremote.agent ($AGENT_PLIST)"
