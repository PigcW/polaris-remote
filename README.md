# 北极星 Polaris (Polaris Remote)

> Open-source, ultra-low-latency macOS & Web remote desktop, wireless second screen, and P2P/multi-relay workstation built with ScreenCaptureKit, VideoToolbox, WebCodecs/WebGL2, and Node.js.

**北极星 Polaris** 是一套面向个人工作站、混合云主机与局域网环境设计的开源超低延迟远程控制与无线副屏系统：原生 macOS 硬件采集编码 + WebGL2/WebCodecs 零拷贝渲染 + IPv6/Tailscale 直连与多中继自建池，完全可自托管、无锁定服务端。

---

## 核心特性

- **原生硬件音视频引擎（macOS）**
  - 基于 Swift `ScreenCaptureKit` + `VideoToolbox` 的 H.264/HEVC 硬件编码，支持真 4K/HiDPI 推流与低延迟输入注入。
  - 内置**软件级流量节省**：静止画面智能跳帧（dirtyRects 空区域检测 + `--still-skip`）与系统音频数字静音门限（350ms hangover），办公/待机场景大幅降低中转带宽消耗。
  - `WebCodecs` + `WebGL2` / `AudioWorklet` 低延迟客户端渲染管线，支持远程终端（PTY / `tmux`）、双向剪贴板与端内文件互传。
- **无线副屏（Wireless Second Screen）**
  - 将手机、平板或任意浏览器变成受控 Mac 的无线扩展副屏（支持触控/手势输入与 UDP WebRTC 传输）。
- **零信任账号体系与加密凭据保管**
  - 账号体系支持 `X-Account-Token` HMAC 签名绑定，客户端本地采用加密存储（`secrets.enc`）隔离敏感 Token、锁屏解锁密码与自定义 TURN 凭据。
  - 支持远程隐私防窥屏与一键锁屏保护。
- **双栈穿透 + 免费第三方 TURN 中继池**
  - **智能双栈候选策略**：公网连接放行全球单播 IPv6（`2xxx:`/`3xxx:`）与 Tailscale / EasyTier 组网网段（`100.64.0.0/10`），同时拦截代理 Fake-IP（`198.18/19`）、链路本地地址（`fe80::`/`169.254`）及回环地址，防止冲垮本机代理。
  - **后端多中继池**：支持接入 Cloudflare Realtime TURN（免费额度）、自建主节点 `coturn` 以及多地区独立 TURN（如 CN2 GIA / 海外节点 JSON 配置）。
  - **用户自带免费第三方中继（BYO TURN/STUN）**：在「设置 -> 网络」直接粘贴 Metered / OpenRelay / Cloudflare 或通用 JSON 配置（加密存于本地，优先合并进 WebRTC ICE 池，并附带真实 `RTCPeerConnection` 连通性测试）。
- **安全自动更新机制（Ed25519 + Apple Developer ID）**
  - 服务端下发 Ed25519 签名清单（含防降级 `publishedAt` 与 `minSupportedVersion` 校验），客户端 fail-closed 验签、HTTP `Range` 断点续传、SHA-256 核验并调用 macOS `codesign --verify --deep --strict` 校验 `.app` Team ID 后原地原子替换重启。

---

## 技术栈

| 层级 | 实现 |
| --- | --- |
| 桌面端 / 主控端 | Electron 35 + React 19 + TypeScript + Tailwind CSS v4 |
| 原生采集与输入（macOS） | Swift (`ScreenCaptureKit` / `VideoToolbox`) + Objective-C++ Node Addon (`ApplicationServices` / `IOKit`) |
| 信令与中继后端 | Node.js 22 + SQLite WAL + `ws` |
| 边缘信令（可选） | Cloudflare Workers + Durable Objects (`SQLite`) |
| 媒体转发（可选） | `coturn` Docker / Cloudflare Realtime TURN / 用户自定义 TURN |

---

## 快速开始（本地开发）

### 1. 环境准备

- **Node.js** `>= 20`（推荐 Node 22）
- **macOS**（若需编译原生态采集与键鼠输入辅助组件，需 Xcode Command Line Tools：`xcode-select --install`）

### 2. 安装依赖与启动

```bash
git clone https://github.com/ehomekevin/polaris-remote.git
cd polaris-remote
npm install

# 1) 编译 macOS 原生媒体/输入二进制（macOS 环境）
npm run build:native

# 2) 启动信令服务器 (:9446) + Vite Web 前端 (:5173)
npm run dev

# 3) 或直接启动 Electron 桌面端开发模式
npm run electron:dev
```

### 3. 运行契约与回归测试

```bash
npm run build
npm run test:contracts
```

测试覆盖 IPC/事件与端点契约、配置加密存储与鉴权、Ed25519 更新验签及断点续传、多 TURN 中继池、IPv6/Tailscale 候选过滤以及用户自定义 TURN 解析。

---

## 自托管部署指南

### 方案 A：Docker + 已有 Nginx 宿主机部署（推荐）

参见 [deploy/aliyun-ecs/.env.example](deploy/aliyun-ecs/.env.example)、[deploy/aliyun-ecs/docker-compose.nginx.yml](deploy/aliyun-ecs/docker-compose.nginx.yml) 与 [deploy/aliyun-ecs/nginx-easyremote.conf](deploy/aliyun-ecs/nginx-easyremote.conf)：

1. 在服务器准备目录（例如 `/opt/easyremote`），复制环境变量模板：
   ```bash
   cp deploy/aliyun-ecs/.env.example .env
   ```
   填写你的 `EASYREMOTE_DOMAIN`（如 `remote.example.com`）、`EASYREMOTE_PUBLIC_IP`、`EASYREMOTE_AUTH_TOKEN`、`EASYREMOTE_TURN_SECRET`（以及可选的 `EASYREMOTE_CF_TURN_TOKEN_ID` / `EASYREMOTE_CF_TURN_API_TOKEN`）。
2. 将 `nginx-easyremote.conf` 中的 `remote.example.com` 与证书路径替换为你的域名并重载 Nginx。
3. 启动信令 + `coturn` 容器：
   ```bash
   docker compose --env-file .env -f deploy/aliyun-ecs/docker-compose.nginx.yml up -d --build
   ```

### 方案 B：扩展独立 TURN 中继节点

如需在海外 / CN2 GIA VPS 增设独立 UDP/TCP 中继，可直接使用 [deploy/relay-node/docker-compose.coturn.yml](deploy/relay-node/docker-compose.coturn.yml) 一键拉起 `coturn`，再在主后端 `.env` 中填入 `EASYREMOTE_CN2_TURN_URL` / `EASYREMOTE_CN2_TURN_SECRET` 或 `EASYREMOTE_EXTRA_RELAYS_JSON`。

### 方案 C：Cloudflare Workers 边缘信令（可选）

参见 [deploy/cloudflare-edge/README.md](deploy/cloudflare-edge/README.md)，通过 Durable Objects 运行边缘 WebSocket 信令：

```bash
cd deploy/cloudflare-edge
npm install
npx wrangler login
npx wrangler secret put EASYREMOTE_AUTH_TOKEN
npm run deploy
```

### 客户端自带免费第三方 TURN

无需部署私有 `coturn` 也可直接在桌面端 / Web 端「设置 -> 网络 -> 第三方中继池」粘贴你申请的 Cloudflare Realtime TURN、Metered Open Relay 等 ICE JSON 或 `turn:` URL 列表，客户端会加密保存在本地、优先加入 WebRTC ICE 服务器池并支持一键实测中继连通性。

---

## macOS 打包、公证与 Ed25519 自动更新

仓库中不包含任何私人签名证书、Team ID、域名或更新公钥。构建与发版流程由环境变量或仓库外的 `~/.polaris-release/release.env` 驱动（详见 [docs/versioning.md](docs/versioning.md)）：

```bash
# 1. 在仓库外生成 Ed25519 更新签名密钥，并写入 ~/.polaris-release/release.env
npm run release:keygen -- --write-pubkey

# 2. 在 ~/.polaris-release/release.env 中补充签名与发布配置（权限建议 600）：
# POLARIS_SIGN_IDENTITY="Developer ID Application: ..."
# POLARIS_NOTARY_PROFILE="your-notary-profile"
# POLARIS_TEAM_ID="YOURTEAMID"
# POLARIS_BUILD_HOST="mac-build-host"
# POLARIS_ECS_HOST="relay-ecs-host"
# POLARIS_ENDPOINT="https://remote.example.com"
# VITE_DEFAULT_SIGNALING_URL="wss://remote.example.com/ws"
# VITE_ALIYUN_SIGNALING_URL="wss://remote.example.com/ws"
# VITE_TURN_URL="turn:203.0.113.10:3478"

# 3. 递增版本号、预检及自动构建公证并发布：
npm run release:bump -- patch
npm run release:ship            # Dry-run 预检
npm run release:ship -- --yes   # 真实打包、公证并发布签名 manifest
```

---

## 开源协议

基于 [MIT License](LICENSE) 开源。
