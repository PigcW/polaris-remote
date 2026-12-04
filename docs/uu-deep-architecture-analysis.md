# UURemote v4.46.0 (Build 630) 深度逆向分析与 EasyRemote 1:1 架构还原方案

> **分析目标**: `/Applications/UURemote.app` (v4.46.0, build 630, `com.netease.uuremote`)
> **重构品牌**: EasyRemote (`com.easyremote.app`)

---

## 1. 证据清单与可信度边界

本报告严格区分 **REA 正式工具采集的 Evidence** 与 **直接二进制/资源检查（strings / plutil / ls）**、**架构推断** 以及 **未观测项（Unknowns）**。

### 1.1 REA 正式 Evidence 索引
| 目标组件 | 操作 | SHA-256 (arm64 / bundle) | Formal REA Evidence ID |
| :--- | :--- | :--- | :--- |
| `Contents/Info.plist` | `inspect_plist` | — | `ev_52a616a7dca81e5130bf2ac7c9783ac34fe0d216f951217fb31e1e1a5c497df2` |
| `Contents/Resources/Assets.car` | `inspect_asset_catalog` | — | `ev_ba529946ee4f2fb92af8321fc47e42e63e85bcbf92cb6a3909d43a9d7e369f59` |
| `Contents/MacOS/UURemote` | `inspect_macho` | `4d1cc043161f24ed...` | `ev_a3f027819c8fb79547f4dab266283b0bfc6282644fb86f23b685a456e590715b` |
| `Contents/MacOS/UURemoteService` | `inspect_macho` | `994f5e353eeafe60...` | `ev_ec025176ccdbe79575d070f7229884c8a06b33d2edb8f89c8d6c0963ac7e7147` |
| `Contents/MacOS/UURemoteDaemon` | `inspect_macho` | `96b1837dbcd7e20a...` | `ev_5c5afc54a6426d463cff52d86fe69a14ae3335125208b1d8b4f4a0ef1cee2ee4` |
| `Contents/Helpers/UURemoteServer` | `inspect_macho` | `3f834f06c648b0bf...` | `ev_f09022337798e586d5c0633d7486e2674834becb7131e31083bd6265c6eee6bc` |
| `Contents/Frameworks/libstreamer.dylib` | `inspect_macho` | `0f2f169d196fe015...` | `ev_e6373a98768997ab0d1f15381013f0b7cc51f0e95ab433016135fb046196ecff` |
| `Contents/Helpers/uuyc-cli` | `inspect_macho` | `09acba38169d6017...` | `ev_8214e339302724863271c3dedf1ee9ea7f9a739ec6ad6b0e7d5ac10facbffd3e` |
| `Contents/XPCServices/UURemoteHelper.xpc` | `inspect_macho` | `ce6fecafbf9c83fe...` | `ev_f4a6ecff5e08d11f1976409d002d978f93f529c0ba57328859861da84eaab15f` |

### 1.2 直接辅助检查（非 REA 工具产出）
- **Bundle 布局与 Launchd Plist**：通过 `ls` / `cat` 直接读取 `Contents/Resources/com.netease.uuremote*.plist`、`streamer-config.json`、`Client-Release.xcconfig`。
- **Swift 符号与字符串提取**：通过 `strings -n 6` 提取源码模块路径树、DataChannel 名称、REST API 路径、XPC Mach Service 标识与 Protobuf 消息类型。
- **Known Unknowns**：后端服务器闭源业务逻辑（房间撮合/风控校验内部实现）、`libstreamer.dylib` 内私有二进制握手帧精确字节偏移（符号已被部分 strip）、部分付费会员权益服务端判定逻辑。

---

## 2. 六组件多进程架构与 IPC 拓扑

UURemote 并非单进程桌面应用，而是严格拆分的**六组件多层进程体系**（主控端 UI、会话仲裁 Agent、特权系统守护 Daemon、独立流媒体被控端 Server、诊断守卫 XPC、自动化 CLI）。

```mermaid
flowchart LR
  UI["UURemote (主控端 UI / MetalView / SwiftTerm)"]
  CLI["uuyc-cli (--json XPC CLI)"]
  XPC["UURemoteHelper.xpc (诊断与守护检查)"]
  SVC["UURemoteService (LaunchAgent LoginWindow+Aqua)"]
  DMN["UURemoteDaemon (LaunchDaemon 系统守护)"]
  SRV["UURemoteServer (独立被控端进程 + libstreamer.dylib)"]

  UI <-->|"Mach XPC: com.uuremote.agent.controller"| SVC
  CLI <-->|"Mach XPC: com.netease.uuremote.cli.service"| UI
  UI <-->|"NSXPC: com.netease.uuremote.helper"| XPC
  SVC <-->|"Mach XPC: com.uuremote.daemon"| DMN
  SVC <-->|"Mach XPC: com.uuremote.agent.controlled"| SRV
  XPC -.->|"launchctl guard / diagnostics"| DMN
  XPC -.->|"launchctl guard / diagnostics"| SVC
```

### 各组件职责矩阵（观测事实）
1. **`UURemoteDaemon`** (`com.netease.uuremote.daemon`, LaunchDaemon `KeepAlive=true`, MachService `com.uuremote.daemon`)：
   - `XPCAgentServer.swift`：接受并校验来自 `UURemoteService` 的 XPC 连接（`XPCConnectionVerifier` 校验 Team ID）。
   - `DirectoryGuardian.swift`：守护 `/Library/Application Support/com.netease.uuremote*` 与 `/Library/Caches/com.netease.uuremote.server` 目录权限及完整性。
   - `AppUninstallWatcher.swift` & `UninstallCleaner.swift`：监听应用卸载事件并执行 `bootout-daemon-plist` / `bootout-agent-plist` 清理。
2. **`UURemoteService`** (`com.netease.uuremote.agent`, LaunchAgent `LimitLoadToSessionType=[LoginWindow, Aqua]`, `ProcessType=Interactive`)：
   - 暴露双 MachService：`com.uuremote.agent.controller`（面向 UI 主控）与 `com.uuremote.agent.controlled`（面向被控宿主）。
   - `SubProcessManager.swift`：作为 `UURemoteServer` 的进程监管器（拉起、退避重启、异常退出清理）。
   - `HeartbeatMonitor.swift` & `XPCAgentClient.swift`：维护 `reconnectStateMachine` 与 `com.uuremote.arbitrator` 会话仲裁（单被控端抢占与心跳保活）。
3. **`UURemoteServer`** (`Contents/Helpers/UURemoteServer`, 25.7 MB)：
   - 真正承担被控端全部音视频采集、流媒体传输与系统交互的独立后台进程，直接链接 `@rpath/libstreamer.dylib`，即使用户关闭主 UI 窗口也能保持远控被控在线。
4. **`UURemote`** (`Contents/MacOS/UURemote`, 57 MB)：
   - 纯净主控/设置界面，内置 `MetalView` SDR/HDR10 渲染、`SwiftTerm` 终端、跨平台输入转换器矩阵、`NetworkProxyManager`、`UserDefaultsEncryptor` 及 `UUYCPingTool`。
5. **`UURemoteHelper.xpc` & `uuyc-cli`**：
   - `UURemoteHelper.xpc` 负责诊断管道收集 (`com.netease.uuremote.helper.diagnostics.pipe`) 与 Launchd 状态巡检。
   - `uuyc-cli` 提供标准化 CLI 与 `--json` 机器可读输出 (`version / status / user / device / cloudpc / assist / term / lterm / echo`)。

---

## 3. `libstreamer.dylib` 流媒体引擎与四通道传输栈

通过 `inspect_macho` (`ev_e6373a98...`) 与二进制内部符号观测，`libstreamer.dylib` (22.6 MB) 并非裸浏览器 WebRTC，而是深度定制的实时流媒体内核：

1. **双导出 C/C++ 接口 + ObjC 渲染视图**：
   - `_ExchangeControlledInterface`（被控端发送侧接口）
   - `_ExchangeControllerInterface`（主控端接收侧接口）
   - `MetalView`（支持 sRGB 8-bit SDR 与 BT.2020 10-bit HDR10 Shader 输出）
2. **采集与硬件低延迟编码**：
   - 采集：`ScreenCaptureKit` (`SCStream`) + `IOSurface` + `CGDisplayStreamUpdate` + `CoreAudio` 硬件采样。
   - 编码：`VideoToolbox` 开启 `kVTCompressionPropertyKey_RealTime`、`AllowFrameReordering=false`、`MaxFrameDelayCount=0`、`PrioritizeEncodingSpeedOverQuality`，若低延迟流控不支持自动降级重试。
3. **混合传输协议栈与抗丢包**：
   - 同时包含 **WebRTC (SRTP/DTLS/ICE)**、**QUIC (`quic iv`, `QuicDataChannel`)** 与 **KCP (`DcKcpTransport`, `DcKcpFecGenerator`)**，支持 `relay` 中转回退。
   - 前向纠错：`ulpfec`、`flexfec-03`、`rs-fec-cm256`（Reed-Solomon CM256 分组重建）并随拥塞控制动态开关。
   - BWE 扩展：`abs-send-time`、`abs-capture-time`、`transport-wide-cc-02`、`WebRTC-ProbingScreenshareBwe`、`playout-delay`、`color-space`。
4. **四通道多路复用 DataChannel**：
   - `CONTROL_DATA_CHANNEL`：鼠标、键盘、快捷键、光标状态。
   - `BINARY_DATA_CHANNEL`：文件分块传输 (`ff_file_transfer_ftp2`)、端口映射二进制帧 (`PortMappingFrame`)、剪贴板文件复制。
   - `TEXT_DATA_CHANNEL`：剪贴板文本 (`remote_clipboard_v1..v5`)、终端 PTY/Tmux 数据流、JSON/文本指令。
   - `STREAMER_DATA_CHANNEL`：能力协商 (`NegotiateInfo`)、流控参数、QoS 统计 (`report_qos_stats`) 与 `SimpleAction` / `RpcRequest` (`gv_pb.RpcRequest`)。
5. **策略配置引擎 (`streamer-config.json`)**：
   - 运行时依据角色 (`controller`/`controlled`)、平台 (`windows`/`macos`/`android`)、显卡 (`graphic_cards` 正则匹配如 `GTX 7/9`) 与机型 (`brands`/`models` 如 `Lenovo TB371FC`) 执行 `disable_h265_codec` 与 `set_max_decoder_cap`。

---

## 4. 网络控制面、信令、中转与代理体系

1. **REST 控制面路径（直接提取自二进制）**：
   - 设备与偏好：`/api/v1/device/list`、`/api/v1/device/preferences`、`/api/v1/device/wake_on_lan/info`、`/api/v1/device/wallpaper`、`/api/v1/device/macos/init`
   - 房间与抢占：`/api/v1/room/create`、`/api/v1/room/create/refetch`、`/api/v1/room/join/share/by_code`、`/api/v2/room/join/share/by_confirmation`、`/api/v2/room/share/control_mode`
   - 策略与安全锁：`/api/v1/tool/configures_with_version`、`/api/v1/security/client_lock/send_code`、`/api/v1/security/client_lock/reset`
2. **双模代理管理 (`NetworkProxyManager` & `ControlledProxyManager`)**：
   - 支持 `none` / `system` (`event_proxy_system`) / `manual` (`event_proxy_manual`)，提供真实 `handleProxyTest(_:)` 连通性测速，代理切换触发 `invalidateIdleRoomsForProxyChange()` 重建空闲房间连接。
3. **本机路由安全约束（针对当前实验环境的工程事实）**：
   - 当前 Mac 本机通过 `utun5` 接管代理 (`198.18.0.1`、`100.64.0.0/10` 及 IPv6)，`10.10.10.x` 为直连失败链路。
   - 若 WebRTC UDP ICE 探测上述网段或公网 STUN，会冲垮 TUN 代理导致宿主机/Antigravity 断连；因此直连模式必须严格仅放行真实局域网 IPv4（`192.168.*` / `172.16-31.*` / `127.0.0.1`），并由 **高速中转连接 (TCP WebSocket Relay)** 作为零 UDP 兜底传输路径。

---

## 5. 被控端 18 个核心子系统 (`UURemoteServer`)

| 子系统模块 | 观测到的核心类 / 机制 | 实际承担能力 |
| :--- | :--- | :--- |
| **虚拟屏引擎** | `VirtualDisplayCoordinator`, `NRDVirtualDisplayProvider`, `CGVirtualDisplay`, `CoreGraphicsVirtualDisplayTopologyPositioner` | 动态创建/销毁 Apple `CGVirtualDisplay`、维护虚拟屏拓扑与多屏布局存储 (`MMKVVirtualDisplayStore`) |
| **隐私屏与防偷窥** | `PrivacyScreenManager`, `PrivacyScreenWindowLevelProtector`, `privacy_screen_shortcut` | 在被控端所有屏幕顶层创建受保护的最高窗口层级黑屏/壁纸/锁屏遮罩，并绑定本地快捷键解锁 |
| **系统音量与锁屏** | `SystemVolumeManager`, `LockScreenManager`, `FF_SYSTEM_METRICS_SETTING_AUTO_LOCK` | 会话期间静音被控端、断开后自动锁屏 |
| **跨平台输入矩阵** | `InputManager`, `MacToWindowsTransformer`, `WindowsToMacTransformer`, `MouseEdgePointCompensator` | 跨 OS 键码/修饰键重映射（Command/Option/Control/Delete）、边缘光标补偿、文本直注 |
| **光标同步** | `CursorManager`, `CursorShapeCache`, `CursorVisibilityChecker` | 采集系统光标位置、形状与热点并随控制流同步 |
| **剪贴板与拖拽** | `ClipboardPCManager`, `DragDropPasteSession`, `remote_clipboard_v1..v5` | 双向文本与跨机文件拷贝任务队列 (`ClipboardOperationQueue`) |
| **断点续传文件** | `FileTransferReceiveOperation`, `FileTransferResumeStore`, `FF_FILE_TRANSFER_FTP2_RESUMABLE` | 目录探测、256KB 分块传输、断点续传持久化与冲突处理 |
| **Mux 终端** | `TmuxController`, `TerminalManager+Mux`, `TerminalSession` | 基于 `tmux` 的持久化终端会话管理（检查环境、列表、新建、重命名、杀会话与无 tmux 时 Shell 降级） |
| **端口映射隧道** | `PortMappingHandler`, `PortMappingFrameCodec`, `GvPb_PortMappingFrame` | 多路复用帧编解码，双向代理 TCP 流量 |
| **系统指标 & QoS** | `SystemMetricsHandler`, `QosStatsHandler`, `FF_SYSTEM_METRICS` | 周期回报 CPU/内存/显示器/延迟/丢包/码率 |

---

## 6. 多进程持久化与加密配置体系

1. **`MMKV` 跨进程 KV**：主控 UI、Service、Server 共享多进程配置根目录，支持进程间崩溃自动恢复 (`restoreAllMultiProcessFromDirectory`)。
2. **`UserDefaultsEncryptor` (CryptoKit AES-GCM)**：结合机器硬件 UUID (`getMachineUUID`) 生成密封盒 (`sealedBox.combined`) 加密保存敏感凭据（客户端安全锁密码、代理认证密码等）。
3. **设备级偏好 (`device_preferences`)**：按目标设备持久化分辨率模式、FPS、画质、色彩模式、隐私屏、静音、自动锁屏与中转模式，重连同一设备自动恢复。

---

## 7. EasyRemote v1 → v2 1:1 深度重构差距对照表

| 架构维度 | 当前 v1 基线 | UU 远程 1:1 标准 | 本次 v2 重构方案 |
| :--- | :--- | :--- | :--- |
| **进程模型** | Electron 单体进程 + `hostAgent.cjs` | Daemon + Service(Broker) + Server(Host) + UI + CLI | 建立 `runtime/daemon.mjs` + `runtime/service.mjs` + `runtime/hostServer.mjs` + `cli/easyremote-cli.mjs` + Launchd plists，通过 UDS RPC 通信（Electron 自动拉起并兼容独立运行） |
| **流媒体与通道** | 单一 `easyremote-control` DC + 固定 4Mbps WebRTC | `libstreamer` 4 通道 + `NegotiateInfo` + `streamer-config.json` + TCP 中转兜底 | 完整实现 4 条 DataChannel、`NegotiateInfo` 能力协商、`config/streamer-config.json` 策略引擎，并实装**高速中转 TCP 视频帧通道** |
| **控制面与房间** | 仅 WS 注册与透传 | REST API + 房间状态机 + 抢占通知 (`takeover`) + 设备偏好 | `server/roomManager.mjs` + 完整 `/api/v1/*` REST 路由 + `relay:frame`/`relay:channel` 转发 + 抢占通知 |
| **macOS 原生内核** | 鼠标/键盘/屏幕模式列表与切换 | `CGVirtualDisplay` + CoreAudio 静音 + 光标形状 + 边缘补偿 + 隐私屏窗口 | 扩展 `easyremote_input_addon.mm` 支持 `CGVirtualDisplay`、CoreAudio `set_audio_mute`、`get_cursor_info`、`mouse_move_relative`、`text_input`、`get_machine_uuid`；Electron 主进程实现真全屏防偷窥隐私遮罩窗与全局解锁快捷键 |
| **被控子系统** | 30MB 单次读文件 / 普通 zsh / 无真实代理应用 / 无剪贴板同步 | 分块断点续传 + Tmux + 真代理测速与应用 + 双向剪贴板 + WoL + 跨 OS 键位转换器 | 新增 `fileTransferEngine.mjs`、`tmuxController.mjs`、`proxyManager.mjs`、`wolSender.mjs`、`systemMetrics.mjs`、主进程剪贴板同步、`src/services/inputTransformer.ts` |
| **配置与安全** | 明文 `localStorage` | AES-GCM 硬件密钥加密 + 多进程共享目录 + 设备级偏好持久化 | 新增 `shared/configStore.mjs` (`~/.easyremote/` + AES-256-GCM 密文库 + 设备偏好自动保存与回填) |
