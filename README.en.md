<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/ehomekevin/polaris-remote/main/public/brand/polaris-lockup-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/ehomekevin/polaris-remote/main/public/brand/polaris-lockup-light.png" />
  <img src="https://raw.githubusercontent.com/ehomekevin/polaris-remote/main/public/brand/polaris-lockup-light.png" alt="Polaris Remote" width="360" />
</picture>

### Ultra-Low-Latency Remote Desktop, Wireless Second Screen & Developer Workbench

*Open-source macOS & Web Remote Control built with ScreenCaptureKit, VideoToolbox, WebCodecs/WebGL2, and Dual-Stack Multi-Relay*

<p>
  <a href="./README.md">简体中文</a> · <strong>English</strong>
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
  <a href="#-key-features">Features</a> •
  <a href="#-architecture">Architecture</a> •
  <a href="#-quick-start">Quick Start</a> •
  <a href="#-self-hosting">Self-Hosting</a> •
  <a href="#-packaging--auto-updates">Packaging & Updates</a> •
  <a href="https://x.com/Egg_2rich">X (@Egg_2rich)</a> •
  <a href="./.github/CONTRIBUTING.md">Contributing</a>
</p>

</div>

---

**Polaris Remote** (**北极星 Polaris**) is an open-source, self-hostable remote workstation and wireless second-screen platform tailored for personal Macs, hybrid cloud hosts, and remote coding setups—combining **native macOS hardware encoding (`ScreenCaptureKit` + `VideoToolbox`)**, **`WebCodecs` / `WebGL2` rendering**, **dual-stack IPv6 + Tailscale P2P**, and **multi-tier TURN relay pools** with zero vendor lock-in.

---

## ✨ Key Features

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>🎬 Native 4K Hardware Media Engine</h3>
      <ul>
        <li><strong>Zero-Copy Hardware Pipeline</strong>: Swift <code>ScreenCaptureKit</code> + <code>VideoToolbox</code> H.264/HEVC encoding for true 4K/HiDPI streaming and responsive input injection.</li>
        <li><strong>Low-Latency Client Playback</strong>: <code>WebCodecs</code> + <code>WebGL2 CAS</code> sharpening shader and <code>AudioWorklet</code> PCM playback.</li>
        <li><strong>Built-In Bandwidth Saver</strong>: Intelligent still-frame skipping (<code>dirtyRects</code> + <code>--still-skip</code>) and 350ms digital audio silence gate dramatically reduce relay traffic during idle/coding workflows.</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <h3>🌐 Dual-Stack NAT Traversal & Resilience</h3>
      <ul>
        <li><strong>Proxy-Safe ICE Filtering</strong>: Permits global IPv6 (<code>2xxx:</code>/<code>3xxx:</code>) and Tailscale/EasyTier CGNAT (<code>100.64.0.0/10</code>) while blocking TUN Fake-IPs (<code>198.18/19</code>) and link-local addresses.</li>
        <li><strong>Weak-Network Recovery</strong>: Automatic <code>ICE Restart</code> on drops, dedicated unordered <code>MOUSE_MOVE_CHANNEL</code> to prevent head-of-line blocking, and AIMD soft-BWE bitrate adaptation.</li>
        <li><strong>Multi-Tier & BYO TURN</strong>: Combine Cloudflare Realtime TURN, self-hosted <code>coturn</code> pools, or paste custom third-party TURN/STUN JSON directly in Settings.</li>
      </ul>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>🛠️ Built-In Developer Workbench</h3>
      <ul>
        <li><strong>Isolated Remote Chrome (CDP)</strong>: Headless browser streaming with Held-ACK sliding-window backpressure—no fighting over the host cursor.</li>
        <li><strong>Binary TCP Port Tunneling</strong>: Auto-discovers listening dev ports on the remote machine and tunnels them over raw binary WebSockets.</li>
        <li><strong>Persistent PTY & Wireless Display</strong>: Rust PTY daemon with scrollback restore (plus <code>tmux</code> fallback), file transfer, and touch-enabled iPad/mobile second screen.</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <h3>🔒 Zero-Trust Security & Auto-Updates</h3>
      <ul>
        <li><strong>Encrypted Local Vault</strong>: <code>X-Account-Token</code> HMAC session binding; tokens, unlock credentials, and custom TURN secrets stay sealed in local <code>secrets.enc</code>.</li>
        <li><strong>Privacy Safeguards</strong>: Remote privacy curtain, auto-lock on disconnect, and OS-level always-on-top Picture-in-Picture mode.</li>
        <li><strong>Ed25519 + Apple Notarized Updates</strong>: Anti-downgrade signed manifests, HTTP <code>Range</code> resume, SHA-256 verification, and macOS <code>codesign</code> Team ID enforcement.</li>
      </ul>
    </td>
  </tr>
</table>

---

## 🧭 Architecture

```mermaid
flowchart LR
  subgraph Ctrl["Controller (Electron 35 / Web)"]
    UI["React 19 UI + WebGL2 CAS + WebCodecs"]
    TUN_C["Binary Port Tunnel / Remote Chrome / PTY"]
  end

  subgraph Signal["Signaling & Control Plane"]
    SIG["Node.js 22 Signaling / CF Workers DO"]
    OSS["Ed25519 Update Manifest / Aliyun OSS Backup"]
  end

  subgraph Path["Adaptive Transport (L1 → L3 Fallback)"]
    L1["L1 · LAN / IPv6 / Tailscale Direct P2P"]
    L2["L2 · Cloudflare Realtime TURN / BYO TURN"]
    L3["L3 · Self-Hosted Coturn Pool & WS TCP"]
  end

  subgraph Host["Controlled Host (macOS)"]
    NAT["Swift ScreenCaptureKit + VideoToolbox"]
    INP["ObjC++ CGEvent Injection & Virtual Display"]
    SUB["Port Scanner / Chrome CDP / Rust PTY"]
  end

  UI <-->|"Signaling / ICE"| SIG
  SIG -.->|"Manifest / Ops"| OSS
  UI <-->|"WebRTC + 5 DataChannels"| Path
  Path <-->|"HW Video + Mouse Channel"| NAT
  Path <-->|"Input / Clipboard / Files"| INP
  TUN_C <-->|"/api/v1/tunnel-ws"| SUB
```

---

## 📦 Tech Stack

| Layer | Implementation |
| :--- | :--- |
| **Desktop & UI** | Electron 35 · React 19 · TypeScript · Tailwind CSS v4 · WebCodecs / WebGL2 |
| **macOS Native Engine** | Swift (`ScreenCaptureKit` / `VideoToolbox`) · Objective-C++ Node Addon (`ApplicationServices` / `IOKit`) |
| **Developer Subsystems** | Rust PTY Daemon (`portable-pty` + `alacritty_terminal`) · Chrome CDP Screencast · Binary TCP Tunnel |
| **Signaling Backend** | Node.js 22 · SQLite WAL · `ws` · Optional Cloudflare Workers + Durable Objects (`SQLite`) |
| **NAT & Media Relay** | `coturn` Docker · Cloudflare Realtime TURN · User-supplied BYO TURN/STUN |

---

## 🚀 Quick Start

### Prerequisites

- **Node.js** `>= 20` (**Node 22** recommended)
- **macOS** with Xcode Command Line Tools (`xcode-select --install`) for building native Swift/ObjC++ components

### Install & Run Locally

```bash
# 1. Clone and install dependencies
git clone https://github.com/ehomekevin/polaris-remote.git
cd polaris-remote
npm install

# 2. Build macOS native media & input helpers (on macOS)
npm run build:native

# 3. Start signaling server (:9446) + Vite Web UI (:5173)
npm run dev

# 4. Or launch the Electron desktop app in dev mode
npm run electron:dev
```

### Build & Regression Tests

```bash
npm run build
npm run test:contracts
```

---

## ☁️ Self-Hosting

<details>
<summary><strong>Option A: Docker + Existing Host Nginx (Recommended)</strong></summary>

See [deploy/aliyun-ecs/.env.example](./deploy/aliyun-ecs/.env.example), [deploy/aliyun-ecs/docker-compose.nginx.yml](./deploy/aliyun-ecs/docker-compose.nginx.yml), and [deploy/aliyun-ecs/nginx-easyremote.conf](./deploy/aliyun-ecs/nginx-easyremote.conf):

1. Copy `.env.example` to `.env` and fill in `EASYREMOTE_DOMAIN`, `EASYREMOTE_PUBLIC_IP`, `EASYREMOTE_AUTH_TOKEN`, and `EASYREMOTE_TURN_SECRET`.
2. Update the server domain and TLS paths in `nginx-easyremote.conf`, then reload Nginx.
3. Launch the signaling + quota-protected `coturn` stack:
   ```bash
   docker compose --env-file .env -f deploy/aliyun-ecs/docker-compose.nginx.yml up -d --build
   ```

</details>

<details>
<summary><strong>Option B: Scale Out Dedicated Regional Coturn Nodes</strong></summary>

Spin up standalone regional `coturn` relays using [deploy/relay-node/docker-compose.coturn.yml](./deploy/relay-node/docker-compose.coturn.yml), then register them on the main server via `EASYREMOTE_CN2_TURN_URL` / `EASYREMOTE_CN2_TURN_SECRET` or `EASYREMOTE_EXTRA_RELAYS_JSON`.

</details>

<details>
<summary><strong>Option C: Cloudflare Workers Edge Signaling (Optional)</strong></summary>

See [deploy/cloudflare-edge/README.md](./deploy/cloudflare-edge/README.md) for deploying globally distributed Durable Object signaling:

```bash
cd deploy/cloudflare-edge
npm install
npx wrangler login
npx wrangler secret put EASYREMOTE_AUTH_TOKEN
npm run deploy
```

</details>

<details>
<summary><strong>Option D: Zero-Server BYO Free Third-Party TURN</strong></summary>

Paste any Cloudflare Realtime TURN, Metered Open Relay, or standard ICE JSON / `turn:` URL list in **Settings → Network → Third-Party Relay Pool**. Credentials are encrypted locally in `secrets.enc` and verified via live `RTCPeerConnection` probing.

</details>

---

## 📦 Packaging & Auto-Updates

No private signing identities, Team IDs, domains, or Ed25519 keys are stored in this repository. All release settings live outside the repo in `~/.polaris-release/release.env` (see [docs/versioning.md](./docs/versioning.md)):

<details>
<summary><strong>Show Release & Notarization Commands</strong></summary>

```bash
npm run release:keygen -- --write-pubkey
npm run release:bump -- patch
npm run release:ship            # Dry-run preflight
npm run release:ship -- --yes   # Build, sign, Apple-notarize & publish manifest
```

</details>

---

## 📚 Documentation Index

| Document | Description |
| :--- | :--- |
| [README.md](./README.md) | 简体中文项目首页（Chinese Documentation） |
| [docs/versioning.md](./docs/versioning.md) | Semantic Versioning, `CFBundleVersion` mapping & release pipeline |
| [deploy/aliyun-ecs/README.md](./deploy/aliyun-ecs/README.md) | Host Nginx + Coturn firewall ports & setup guide |
| [deploy/cloudflare-edge/README.md](./deploy/cloudflare-edge/README.md) | Cloudflare Workers & Durable Objects deployment |
| [.github/CONTRIBUTING.md](./.github/CONTRIBUTING.md) | Contribution guidelines, testing & privacy gate checklist |

---

## 🤝 Contributing & Connect

Contributions are welcome! Feel free to file a [Bug Report](https://github.com/ehomekevin/polaris-remote/issues/new?template=bug_report.yml), submit a [Feature Request](https://github.com/ehomekevin/polaris-remote/issues/new?template=feature_request.yml), or open a Pull Request (please read the [Contributing Guide](./.github/CONTRIBUTING.md)).

- **Follow on X (Twitter)**: [@Egg_2rich](https://x.com/Egg_2rich) — sharing updates on AI coding workflows, macOS engineering, and low-latency remote tools.
- **License**: Released under the [MIT License](./LICENSE).
