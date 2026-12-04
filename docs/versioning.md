# 北极星 Polaris 版本号规范（Semantic Versioning）

北极星 Polaris 自 **v1.0.0** 起严格采用三段式语义化版本号格式：`MAJOR.MINOR.PATCH`（例：`1.0.0`），并与 macOS Bundle Build 号及自动更新器中的 `minSupportedVersion` 联动。

---

## 一、版本号字段定义（`X.Y.Z`）

| 字段位置 | 名称 | 触发条件与更新类型 | 归零规则 | 更新器行为与 `minSupportedVersion` 联动 |
| :--- | :--- | :--- | :--- | :--- |
| **第 1 位 `X`**<br>如 `1.0.0 → 2.0.0` | **主版本号 (`MAJOR`)** | **架构换代 / 不兼容变更**<br>• 信令/媒体/安全签名协议破坏性升级<br>• 底层架构或核心交互全面重构<br>• 数据格式或认证机制重大迁移 | `Y` 与 `Z` 同步归 `0` | 通常需要同步抬高 `minSupportedVersion`（如设为 `2.0.0`），客户端检测后触发**「强制/必须升级」**，阻断旧协议接入风险。 |
| **第 2 位 `Y`**<br>如 `1.0.0 → 1.1.0` | **次版本号 (`MINOR`)** | **向下兼容的新功能迭代**<br>• 新增远程能力模块（如新传输通道、新外设映射、新权限工具）<br>• 重要界面与体验优化、性能显著提升<br>• 保持兼容现有老客户端连接 | `Z` 归 `0` | `minSupportedVersion` 通常保持不变；旧版本仍可正常使用，客户端提示**「发现新版本」**并提供一键下载安装。 |
| **第 3 位 `Z`**<br>如 `1.0.0 → 1.0.1` | **修订号 (`PATCH`)** | **向下兼容的问题修复与微调**<br>• Bug 修复、崩溃与内存泄漏修复<br>• macOS 权限引导/兼容性适配修补<br>• 安全漏洞补丁与局部细节微调 | 仅递增 `Z` | 风险最低、适合高频小步快跑发布；若为安全高危补丁，可将 `minSupportedVersion` 上调至该修复版本。 |

---

## 二、衍生版本号映射

- **`Info.plist` `CFBundleShortVersionString`**：直接使用 `X.Y.Z`（例如 `1.0.0`）。
- **`Info.plist` `CFBundleVersion`**：自动由 `scripts/pack-mac-app.sh` 按公式计算：
  `MAJOR * 10000 + MINOR * 100 + PATCH`
  - `1.0.0` → `10000`
  - `1.0.1` → `10001`
  - `1.2.3` → `10203`
  - `2.0.0` → `20000`
- **更新清单验签**：`shared/updateManifest.cjs` 强制校验 `X.Y.Z` 全数字格式，并要求 `minSupportedVersion <= latestVersion` 且 `publishedAt` 单调递增，从协议层杜绝回滚与降级攻击。

---

## 三、日常发版标准流程

1. **按本次改动性质升版**：
   - 修复类（PATCH）：`npm run release:bump -- patch`（`1.0.0 → 1.0.1`）
   - 功能类（MINOR）：`npm run release:bump -- minor`（`1.0.0 → 1.1.0`）
   - 架构换代（MAJOR）：`npm run release:bump -- major`（`1.0.0 → 2.0.0`）
   - 先预演确认变更：`npm run release:bump -- patch --dry-run`
2. **发版预检（Dry-Run）**：
   `npm run release:ship -- --notes "本次更新说明"`
3. **正式一键构建、Apple 公证、签名并上线**：
   `npm run release:ship -- --yes --notes "本次更新说明"`
