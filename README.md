<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/ehomekevin/polaris-remote/main/public/brand/polaris-lockup-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/ehomekevin/polaris-remote/main/public/brand/polaris-lockup-light.png" />
  <img src="https://raw.githubusercontent.com/ehomekevin/polaris-remote/main/public/brand/polaris-lockup-light.png" alt="北极星 Polaris" width="360" />
</picture>

### 超低延迟跨屏远控、无线副屏与开发者远程工作台

*Open-source macOS & Web Remote Desktop powered by ScreenCaptureKit, VideoToolbox, WebCodecs/WebGL2, and Dual-Stack Multi-Relay*

<p>
  <strong>简体中文</strong> · <a href="./README.en.md">English</a>
</p>

<p>
  <a href="https://github.com/ehomekevin/polaris-remote/actions/workflows/ci.yml">
    <img src="https://img.shields.io/github/actions/workflow/status/ehomekevin/polaris-remote/ci.yml?branch=main&style=flat-square&logo=githubactions&label=CI" alt="CI Status" />
  </a>
  <a href="https://github.com/ehomekevin/polaris-remote/releases">
    <img src="https://img.shields.io/badge/release-v1.0.2-5E97FF?style=flat-square&logo=apple" alt="Version v1.0.2" />
  </a>
  <img src="https://img.shields.io/badge/Electron-35-47848F?style=flat-square&logo=electron&logoColor=white" alt="Electron 35" />
  <img src="https://img.shields.io/badge/Node.js-%E2%89%A520-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js >= 20" />
  <img src="https://img.shields.io/badge/platform-macOS%20%7C%20Web-18181B?style=flat-square" alt="Platform macOS | Web" />
  <a href="./LICENSE">
    <img src="https://img.shields.io/badge/license-MIT-34D399?style=flat-square" alt="MIT License" />
  </a>
  <a href="https://x.com/Egg_2rich">
    <img src="https://img.shields.io/badge/X-@Egg__2rich-000000?style=flat-square&logo=x&logoColor=white" alt="X @Egg_2rich" />
  </a>
</p>

<p>
  <a href="#-核心特性">核心特性</a> •
  <a href="#-架构与传输链路">架构拓扑</a> •
  <a href="#-快速开始">快速开始</a> •
  <a href="#-自托管部署指南">自托管部署</a> •
  <a href="#-打包公证与自动更新">发版与更新</a> •
  <a href="https://x.com/Egg_2rich">X (@Egg_2rich)</a> •
  <a href="./.github/CONTRIBUTING.md">参与贡献</a>
</p>

</div>

---

**北极星 Polaris**（`Polaris Remote`）是一套面向个人工作站、混合云主机与多机协作开发的开源远程桌面与协作系统：结合 **macOS 原生硬件采集编码（ScreenCaptureKit + VideoToolbox）**、**WebCodecs / WebGL2 低延迟渲染**、**IPv6 / Tailscale 组网直连** 与 **多级免费/自建 TURN 中继池**，全程可自托管、无商业锁定。

---

## ✨ 核心特性

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>🎬 原生 4K 硬件音视频引擎</h3>
      <ul>
        <li><strong>硬件零拷贝链路</strong>：Swift <code>ScreenCaptureKit</code> + <code>VideoToolbox</code> 硬编 H.264 / HEVC，支持 Retina 真 4K / HiDPI 推流。</li>
        <li><strong>客户端高性能渲染</strong>：<code>WebCodecs</code> + <code>WebGL2 CAS</code> 锐化管线与 <code>AudioWorklet</code> 音频播放。</li>
        <li><strong>软件级流量节省</strong>：静止画面智能跳帧（<code>dirtyRects</code> + <code>--still-skip</code>）与 350ms 音频静音门限，显著压低中转带宽消耗。</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <h3>🌐 双栈穿透与弱网抗抖动</h3>
      <ul>
        <li><strong>智能 ICE 过滤</strong>：放行公网 IPv6（<code>2xxx:</code>/<code>3xxx:</code>）与 Tailscale / EasyTier 网段（<code>100.64.0.0/10</code>），自动拦截 TUN Fake-IP（<code>198.18/19</code>）与 <code>fe80::</code> 防冲垮本地代理。</li>
        <li><strong>无感恢复与软 BWE</strong>：断连自动 <code>ICE Restart</code>、独立无序 <code>MOUSE_MOVE_CHANNEL</code> 消除队头阻塞，以及基于 <code>getStats()</code> 的 AIMD 动态码率调节。</li>
        <li><strong>多级中继与 BYO TURN</strong>：无缝对接 Cloudflare Realtime TURN（免费额度）、自建 <code>coturn</code> 池，或设置页直接导入第三方 ICE JSON。</li>
      </ul>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>🛠️ 面向开发者的远程工具箱</h3>
      <ul>
        <li><strong>独立远程 Chrome（CDP）</strong>：无头浏览器远程操作 + Held-ACK 滑动窗口背压，不抢占宿主机鼠标。</li>
        <li><strong>二进制 TCP 端口隧道</strong>：自动扫描远端监听端口（Vite / Next.js / 服务端口），走纯二进制 WebSocket 一键映射到本机。</li>
        <li><strong>持久化 PTY 终端 & 无线副屏</strong>：原生 Rust PTY 守护进程（兼容 <code>tmux</code> 回退）、端内文件互传，以及手机/平板触控无线副屏。</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <h3>🔒 零信任安全与自动更新</h3>
      <ul>
        <li><strong>加密凭据隔离</strong>：<code>X-Account-Token</code> HMAC 绑定，敏感 Token、锁屏密码与自定义 TURN 配置均以 <code>secrets.enc</code> 加密存于本地。</li>
        <li><strong>隐私防窥与安全锁</strong>：支持远端防窥屏遮罩、断开自动锁屏与独立置顶小窗（PiP）。</li>
        <li><strong>Ed25519 + Apple 公证更新</strong>：manifest 签名防降级校验 + HTTP <code>Range</code> 断点续传 + <code>codesign</code> Team ID 核验后原地原子更新。</li>
      </ul>
    </td>
  </tr>
</table>

---

## 🧭 架构与传输链路

```mermaid
flowchart LR
  subgraph Ctrl["主控端 (Electron 35 / Web)"]
    UI["React 19 UI + WebGL2 CAS + WebCodecs"]
    TUN_C["二进制端口隧道 / 远程 Chrome / PTY"]
  end

  subgraph Signal["信令与控制面"]
    SIG["Node.js 22 信令 / CF Workers DO"]
    OSS["Ed25519 更新清单 / 阿里云 OSS 备份"]
  end

  subgraph Path["智能传输通道 (L1 → L3 分层优选)"]
    L1["L1 · 局域网 / IPv6 / Tailscale P2P 直连"]
    L2["L2 · Cloudflare Realtime TURN / BYO TURN"]
    L3["L3 · 自建 Coturn 多节点池 & WS TCP 应急"]
  end

  subgraph Host["被控端 (macOS)"]
    NAT["Swift ScreenCaptureKit + VideoToolbox"]
    INP["ObjC++ CGEvent 输入注入 & 虚拟屏"]
    SUB["端口扫描 / Chrome CDP / Rust PTY"]
  end

  UI <-->|"信令 / ICE 协商"| SIG
  SIG -.->|"配置 / 清单分发"| OSS
  UI <-->|"WebRTC + 5 条 DataChannel"| Path
  Path <-->|"硬编媒体流 + 鼠标通道"| NAT
  Path <-->|"键鼠 / 剪贴板 / 文件"| INP
  TUN_C <-->|"/api/v1/tunnel-ws"| SUB
```

---

## 📦 技术栈

| 层级 | 核心实现 |
| :--- | :--- |
| **桌面与前端** | Electron 35 · React 19 · TypeScript · Tailwind CSS v4 · WebCodecs / WebGL2 |
| **macOS 原生引擎** | Swift (`ScreenCaptureKit` / `VideoToolbox`) · Objective-C++ Node Addon (`ApplicationServices` / `IOKit`) |
| **终端与扩展工具** | Rust PTY Daemon (`portable-pty` + `alacritty_terminal`) · Chrome CDP Screencast · 二进制 TCP 隧道 |
| **信令与持久化** | Node.js 22 · SQLite WAL · `ws` · 可选 Cloudflare Workers + Durable Objects (`SQLite`) |
| **NAT 穿透与中继** | `coturn` Docker · Cloudflare Realtime TURN · 客户端自定义 BYO TURN/STUN |

---

## 🚀 快速开始

### 环境要求

- **Node.js** `>= 20`（推荐 **Node.js 22**）
- **macOS** + Xcode Command Line Tools（用于编译原生采集与输入组件：`xcode-select --install`）

### 安装与本地运行

```bash
# 1. 克隆仓库并安装依赖
git clone https://github.com/ehomekevin/polaris-remote.git
cd polaris-remote
npm install

# 2. 编译 macOS 原生音视频与输入二进制（macOS 环境）
npm run build:native

# 3. 启动信令服务端 (:9446) + Vite Web 前端 (:5173)
npm run dev

# 4. 或启动 Electron 桌面端开发模式
npm run electron:dev
```

### 构建与回归验证

```bash
npm run build           # TypeScript 类型检查 + Vite 生产构建
npm run test:contracts  # 契约、更新签名、中继池及 OSS 备份全套回归测试
```

> [!TIP]
> `npm run test:contracts` 完整覆盖 117 个 IPC 通道、FSM 状态机、端口扫描与 Held-ACK 背压、二进制 TCP 隧道、Rust PTY 守护进程、Ed25519 防降级验签、IPv6/Tailscale 候选过滤以及用户自定义 TURN 解析。

---

## ☁️ 自托管部署指南

<details>
<summary><strong>方案 A：Docker + 宿主机 Nginx 部署主节点（推荐）</strong></summary>

完整配置见 [deploy/aliyun-ecs/.env.example](./deploy/aliyun-ecs/.env.example)、[deploy/aliyun-ecs/docker-compose.nginx.yml](./deploy/aliyun-ecs/docker-compose.nginx.yml) 与 [deploy/aliyun-ecs/nginx-easyremote.conf](./deploy/aliyun-ecs/nginx-easyremote.conf)。

1. 复制环境变量模板并填写域名、公网 IP 与强随机密钥：
   ```bash
   cp deploy/aliyun-ecs/.env.example .env
   ```
   主要配置项：`EASYREMOTE_DOMAIN`、`EASYREMOTE_PUBLIC_IP`、`EASYREMOTE_AUTH_TOKEN`、`EASYREMOTE_TURN_SECRET`（以及可选的 `EASYREMOTE_CF_TURN_TOKEN_ID` / `EASYREMOTE_CF_TURN_API_TOKEN`）。
2. 将 `nginx-easyremote.conf` 中的示例域名与 TLS 证书路径替换为你的域名后重载宿主机 Nginx。
3. 启动信令服务与带配额保护的 `coturn` 容器：
   ```bash
   docker compose --env-file .env -f deploy/aliyun-ecs/docker-compose.nginx.yml up -d --build
   ```

</details>

<details>
<summary><strong>方案 B：横向扩展多地区独立 TURN 中继节点</strong></summary>

可在海外 / CN2 GIA VPS 上通过 [deploy/relay-node/docker-compose.coturn.yml](./deploy/relay-node/docker-compose.coturn.yml) 一键部署独立 UDP/TCP `coturn` 节点，随后在主服务端 `.env` 中填入：

- 单组跨境专线：`EASYREMOTE_CN2_TURN_URL` + `EASYREMOTE_CN2_TURN_SECRET`
- 任意多地区 JSON 池：`EASYREMOTE_EXTRA_RELAYS_JSON`

</details>

<details>
<summary><strong>方案 C：Cloudflare Workers 边缘信令（可选）</strong></summary>

基于 Durable Objects (`SQLite`) 与 WebSocket Hibernation 构建全球边缘信令入口，详见 [deploy/cloudflare-edge/README.md](./deploy/cloudflare-edge/README.md)：

```bash
cd deploy/cloudflare-edge
npm install
npx wrangler login
npx wrangler secret put EASYREMOTE_AUTH_TOKEN
npm run deploy
```

</details>

<details>
<summary><strong>方案 D：免自建 · 客户端自带免费第三方 TURN（BYO TURN/STUN）</strong></summary>

无需部署私有 `coturn`，可直接在客户端 **「设置 → 网络 → 第三方中继池」** 粘贴你申请的 **Cloudflare Realtime TURN**、**Metered Open Relay** 等标准 ICE JSON 或 `turn:` URL 列表：

- 凭据使用 AES-256-GCM 加密保存在本地 `secrets.enc`；
- 自动优先注入 WebRTC ICE 候选池；
- 支持一键基于真实 `RTCPeerConnection` 的中继连通性与 RTT 实测。

</details>

<details>
<summary><strong>方案 E：阿里云 OSS 在线热备与 DMG 发布通道</strong></summary>

支持零第三方依赖的 Aliyun OSS HMAC-SHA1 签名客户端，实现 SQLite WAL `VACUUM INTO` 每日在线热备（[deploy/aliyun-ecs/backup-sqlite-oss.sh](./deploy/aliyun-ecs/backup-sqlite-oss.sh)）与桌面安装包 OSS 分发（详见 [docs/versioning.md](./docs/versioning.md)）。

</details>

---

## 📦 打包公证与自动更新

仓库**不包含**任何私人签名证书、Team ID、域名或更新签名私钥。发版流程统一由仓库外的 `~/.polaris-release/release.env` 或环境变量驱动，详见 [docs/versioning.md](./docs/versioning.md)。

<details>
<summary><strong>查看标准构建、公证与发布指令</strong></summary>

```bash
# 1. 生成 Ed25519 更新签名密钥并写入公钥（仓库外保存私钥）
npm run release:keygen -- --write-pubkey

# 2. 在 ~/.polaris-release/release.env 中配置签名与节点参数（建议 chmod 600）
# POLARIS_SIGN_IDENTITY="Developer ID Application: ..."
# POLARIS_NOTARY_PROFILE="your-notary-profile"
# POLARIS_TEAM_ID="YOURTEAMID"
# POLARIS_ENDPOINT="https://remote.example.com"
# VITE_DEFAULT_SIGNALING_URL="wss://remote.example.com/ws"
# VITE_TURN_URL="turn:203.0.113.10:3478"

# 3. 递增版本 → 预检 → 正式打包、公证并推送签名清单
npm run release:bump -- patch
npm run release:ship            # Dry-run 预检
npm run release:ship -- --yes   # 执行构建、Apple 公证与清单发布
```

</details>

---

## 📚 文档导航

| 文档 | 内容说明 |
| :--- | :--- |
| [README.en.md](./README.en.md) | 英文版项目首页说明（English Documentation） |
| [docs/versioning.md](./docs/versioning.md) | 语义化版本号、`CFBundleVersion` 映射与发版规范 |
| [deploy/aliyun-ecs/README.md](./deploy/aliyun-ecs/README.md) | 阿里云 ECS 公网专线与 `coturn` 端口配置说明 |
| [deploy/cloudflare-edge/README.md](./deploy/cloudflare-edge/README.md) | Cloudflare Workers 边缘信令部署步骤 |
| [.github/CONTRIBUTING.md](./.github/CONTRIBUTING.md) | 分支规范、本地测试与双仓隐私门禁要求 |

---

## 🤝 参与贡献与作者联系

欢迎提交 [Bug 反馈](https://github.com/ehomekevin/polaris-remote/issues/new?template=bug_report.yml)、[功能建议](https://github.com/ehomekevin/polaris-remote/issues/new?template=feature_request.yml) 或发起 Pull Request（请先阅读 [贡献指南](./.github/CONTRIBUTING.md)）。

- **作者 X (Twitter)**：[@Egg_2rich](https://x.com/Egg_2rich) — 欢迎关注交流 AI 开发工作流、macOS 工具与远控技术实践。
- **开源协议**：基于 [MIT License](./LICENSE) 开源。
