# EasyRemote — REA 静态取证与 1:1 复刻基线报告

> 本文档记录对本地安装包 `/Applications/UURemote.app` 执行 REA（Reverse Engineer Anything）只读静态取证后的完整事实证据，以及基于该证据构建 **EasyRemote** 的设计边界说明。

---

## 1. 目标应用身份与 REA 证据索引

- **分析目标路径**：`/Applications/UURemote.app`
- **应用包标识**：`com.netease.uuremote`（`CFBundleName: UURemote`，版本 `4.46.0` / Build `630`）
- **应用运行时形态**：原生 macOS Swift / AppKit 应用（非 Electron / WebView 壳），内置 `libstreamer.dylib` 串流引擎、自定义字体 `Barlow-SemiBold.ttf` 与 `GCSupportedGameControllers`（`ExtendedGamepad`）手柄支持。

### REA Evidence 记录

| 操作 (`operation`) | Evidence ID | 核心观测摘要 |
| --- | --- | --- |
| `inspect_plist` | `ev_52a616a7dca81e5130bf2ac7c9783ac34fe0d216f951217fb31e1e1a5c497df2` | 提取 `Info.plist` 元数据：版本号 `4.46.0 (630)`、`ATSApplicationFontsPath: Barlow-SemiBold.ttf`、URL Scheme `uuremote`、`ExtendedGamepad` 手柄声明、`NSDownloadsFolderUsageDescription` 与 `NSMicrophoneUsageDescription` |
| `inspect_asset_catalog` | `ev_ba529946ee4f2fb92af8321fc47e42e63e85bcbf92cb6a3909d43a9d7e369f59` | 解析 `Contents/Resources/Assets.car`（SHA-256: `c6b76f1c...455324`），完整盘点 `1,985` 条记录，包含 `125` 组命名 sRGB 色彩资产（`254` 条 Color rendition）及 `562` 个图像/矢量图标资产 |

### 直接本地化资源观测（与 REA 证据区分）

- 通过 `plutil` 读取 `/Applications/UURemote.app/Contents/Resources/zh-Hans.lproj/Localizable.strings`（共 `1,734` 条词条），确认了完整的界面功能树与交互状态机：
  - **主导航与设备管理**（`Home.*` / `HomeView.*` / `NowDevice.*` / `DeviceManage.*`）：全部设备、我的设备、云设备、无线副屏、远程协助、本机标记、硬件详情（CPU/显卡/内存/网卡/系统版本）、快速启动应用置顶、被控接管弹窗、Wake On LAN 远程开机、重启/关机确认。
  - **远控工具栏与会话控制**（`Control.*`）：悬浮球与深色毛玻璃工具条、实时网络详情（加密通道/直连/中转/平均延时/帧延时/带宽/采集方式/编解码器）、多屏切换、画质（自动/省流 480P/高清 1080P/超清 2K/蓝光 4K/原画）、帧率（30/60/120/144）、分辨率、**真彩与 HDR 互斥校验**、窗口模式（自适应/1:1/小窗模式+不透明度）、高速中转 Beta、外设（智能鼠标/主控端鼠标/被控端鼠标/游戏鼠标模式/手柄）、安全状态（防窥黑屏防护/关闭显示屏/隐私屏保/被控静音/自动锁屏）、声音控制。
  - **文件传输**（`FileTrans.*`）：双栏目录浏览、文件冲突处理（覆盖/保留两者/跳过）、传输任务队列与拖拽发送浮窗。
  - **远程协助**（`Assist.*` / `Assistance.*`）：伙伴设备 ID + 验证码远控、允许控制本机生成动态验证码、收藏设备（添加/备注/编辑/删除）。
  - **终端与端口映射**（`Terminal.*` / `PortMapping.*`）：远程终端与 TCP/UDP 端口映射规则管理。
  - **设置中心**（`Setting.*`）：常规、键盘（快捷键优先级与 macOS→Windows 键位映射）、快捷键录制、安全（含客户端安全锁 `ClientSecurityLock`）、网络代理（直连/系统/手动）。

---

## 2. 从 `Assets.car` 提取的精确设计令牌

| Token 名称 | 观测色值 | 在 EasyRemote 中的用途 |
| --- | --- | --- |
| `BG_Sidebar` | `#F8F8F8` | 左侧主导航栏背景 |
| `White` / `BG_Brand4` | `#FFFFFF` / `#F8FBFD` | 主内容区表面与悬浮卡片背景 |
| `grey7` / `greyLight` | `#F0F2F5` / `#F1F3F6` | 胶囊按钮、次级容器、输入底色 |
| `greyBorder` / `grey5` | `#E0E4EA` / `#D0D2D6` | 分割线与卡片描边 |
| `Brand_Brand1` | `#3A7BFC` | 主品牌蓝（主 CTA、选中高亮） |
| `DragDrop_ButtonTop` / `Brand_Brand2` | `#5B91FD` / `#0B66DD` | 主按钮 Hover / 按下态 |
| `lightBrand` / `Brand_Brand3` | `#DEEAFF` / `#DEF0FF` | 选中浅蓝底色与标签徽章 |
| `color-primary-normal` / `signal` | `#22F5AF` / `#0EFFAF` | 信号薄荷绿（悬浮球信号灯、连接状态绿点） |
| `Functional_Online` | `#33DD36` | 设备在线指示灯、服务器就绪绿点 |
| `Functional_Ready` | `#F57C2C` | 休眠待唤醒 / 需关注状态橙 |
| `Functional_Red` / `Red3` | `#E63E2A` / `#FA4B5A` | 断开连接、警告、删除危险操作 |
| `grey1` / `greyTitle` / `grey3` | `#040B18` / `#606266` / `#8A8D91` | 主文字 / 次级文字 / 辅助说明 |
| `darkSlate` (`custom-button1`) | `#454752` (hover `#515461`) | 远控会话深色毛玻璃工具条与悬浮控制面板 |

---

## 3. EasyRemote 重建边界说明

1. **品牌替换**：所有用户可见界面文案与徽标均统一为 **EasyRemote**，不保留原厂商标与版权声明。
2. **远控与传输模拟引擎**：Web 浏览器沙盒中无法直接采集或接管物理宿主机内核桌面，因此远控会话内嵌了可真实交互的多系统模拟桌面（Windows 11 / macOS / Ubuntu，支持窗口拖拽、记事本输入、VS Code 预览、性能监视、快捷键响应、防窥状态联动与拖放文件交互）、模拟文件传输进度队列与模拟远程终端，所有状态通过 `localStorage` 持久化。
