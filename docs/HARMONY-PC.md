# 鸿蒙 PC 版可行性评估

> 结论先行：**能做，但先要分清「PC 当客户端」还是「PC 当主机」。** 前者是在已有鸿蒙手机端上加一个 2in1 形态，2～4 周能出可用版；后者要把 Node、git、Agent 搬进 HAP 沙箱，技术上可演示，但工程与产品代价是另一个量级。
> 评估时间：2026-12-04。代码事实取自本仓库 `main`（v0.22.4），设备事实取自一台真机（HUAWEI MateBook Pro / HarmonyOS 7.0.0.130 / deviceType=2in1）。

## 1. 一句话判断

| 口径 | 要做什么 | 难度 | 预计工期（熟悉本仓库的人） | 风险 |
|---|---|---|---|---|
| **A. 2in1 瘦客户端**（推荐第一步） | 把 `packages/harmony` 扩成 PC 形态：加 `2in1`、窗口、键鼠、宽屏布局 | 中低 | 3～6 周（可分两个里程碑） | 低 |
| **B. 全功能 PC 客户端** | 新增「电脑」设备角色，放开终端 / 文件 / git / 设置等 RPC，并补对应 UI | 中高 | 2～4 个月 | 中（安全模型、维护面翻倍） |
| **C. 一体化主机** | 在 HAP 里跑 core + daemon + Agent，界面另做 | 很高 | 4～8 个月，且部分能力做不到 | 高（分发、审核、体积、权限、分叉维护） |

**真正的卡点不在鸿蒙适配，而在 Antumi 的架构前提：它必须有一台跑 Node、git、Agent CLI 的机器。** 鸿蒙 PC 能不能「当那台机器」，决定了这是 A 还是 C。

## 2. 现状：代码里已经有什么

| 包 | 规模 | 角色 |
|---|---|---|
| `packages/harmony` | `.ets` 7,951 行 + `.ts` 6,190 行 | 鸿蒙原生**手机**端（ArkTS，stage 模型，API 26），只经 core 的手机网关连接 |
| `packages/desktop` | `src/renderer` 9.7 万行 TS/TSX（`src` 全量 12.6 万行） | Electron 桌面端：看板、聊天、终端、内置浏览器 |
| `packages/core` | 13.9 万行（含测试） | 任务 / 会话 / git / 持久化，纯 Node，可无界面运行 |
| `packages/protocol` | 1.8 万行 | 526 个 RPC 方法的唯一来源；手机端只放行 **51** 个（`MOBILE_METHODS`） |

关键事实：

- 手机端已经是一套完整的「客户端」：配对（Noise）、会话列表、聊天（Markdown、图片、命令确认、todos、用量）、新建会话 / 任务、移交、设置、多电脑。缺的是桌面端才有的东西：终端（`terminals` 7 个 RPC）、文件与 diff（`files` 4 个）、git（12 个）、内置浏览器（40 个）、技能库、插件、MCP、来源自动化、例程。
- 手机端**已经有一点宽屏基础**：`Navigation(this.pathStack).mode(NavigationMode.Auto)`，宽屏会自动变成列表 + 详情双栏；`deviceTypes` 已含 `tablet`。
- **没有一行 PC 适配**：`deviceTypes` 是 `["default", "tablet"]`，没有 `2in1`；全仓 `onHover` / `onKeyEvent` / `onContextMenu` 出现 0 次；没有断点、没有窗口尺寸逻辑；交互大量用 FAB、底部 sheet（`bindSheet` 7 处）。
- 授权模型是「设备角色」：配对时选 `view` 或 `operate`，之后不可改（`mobile-link.test.ts` 有专门用例）。**所以 A 路线今天不需要改 core / protocol**：PC 以 `operate` 设备配对，就拿到手机端全部能力。
- 手机端是 2026-11-30（0.22.2）首发的，到 12-04 已经迭代了四个版本（`CHANGELOG.md`）。**ArkTS 客户端的迭代速度已经被验证过**，这是 A 路线最有利的一条：改动模式、测试（`packages/harmony/test` 70 个用例）、发布链路都是现成的。

## 3. 平台事实（本机取证）

| 项 | 实测 |
|---|---|
| 设备 | HUAWEI MateBook Pro（HAD-W24），20 核，31 GB 内存 |
| 系统 | HarmonyOS 7.0.0.130（`OpenHarmony-7.0.0.130`），`const.ohos.apiversion = 26` |
| 设备类型 | `const.product.devicetype = 2in1` |
| 与工程对齐 | `build-profile.json5` 的 `compatibleSdkVersion = 26.0.0`，与本机 API 26 一致，无需升级 SDK |
| 沙箱内执行 ELF | ✅ 本会话的 `node` / `git` / `curl` 都在 HAP 沙箱里跑（`/data/storage/el2/base/haps/entry/files/bin/`） |
| PTY | ✅ `os.openpty()` 成功（可直接读 `/dev/ptmx` 被拒，但分配本身可用） |
| 本地监听 | ✅ 宿主 GUI 就起在 `127.0.0.1:3120` |
| 构建链 | ❌ 本机**没有** `hdc` / `hvigorw` / DevEco SDK / `java`：**不能在鸿蒙 PC 上构建 HAP** |

最后一条是现实约束：写代码可以在本机，**编译、签名、装到 PC 上仍然需要一台装 DevEco Studio 的电脑**（macOS/Windows/Linux）。仓库的 CI 也只打桌面端和 Android，没有 HAP 流水线（`.github/workflows/` 里没有 harmony）。

## 4. 三条路线拆开看

### A. 2in1 瘦客户端（推荐）

要改的地方都是「适配」，不是「重构」：

| 位置 | 改什么 |
|---|---|
| `packages/harmony/entry/src/main/module.json5` | `deviceTypes` 加 `2in1` |
| `.../entryability/EntryAbility.ets` | 窗口默认尺寸与最小尺寸、标题栏、窗口缩放、`KeyboardAvoidMode` 在 PC 上无键盘时的无害化 |
| `.../pages/Index.ets` | 宽屏常驻侧栏 + 详情（把 `NavigationMode.Auto` 显式化并配 `navBarWidth`）、FAB → 工具栏按钮 |
| `.../pages/Chat.ets` | Enter 发送 / Shift+Enter 换行、hover 态、右键（复制 / 引用）、滚动条、正文最大宽度、图片拖入与粘贴 |
| `.../pages/Settings.ets`、`.../common/Ui.ets` | 双栏、控件 hover / focus / 焦点环，触控尺寸 → 指针尺寸 |
| `.../platform/*` | Push / 角标 / 扫码在 PC 上大概率不可用；`HmsKits.ets` 已是动态 `import` + try/catch 降级，只需实测确认不崩 |

**工期**：M1（能日常用）2～3 周，M2（像个 PC 应用）再加 2～3 周。**上限**：仍然是「手机端的 51/526」，做不了终端和 git。

**建议的验收判据**（四维，可证伪）：

- 功能：`2in1` 包在 MateBook 上安装启动，配对一台主机后能列会话、读聊天、发消息、确认命令、新建会话；断网重连后状态正确。
- 审美：窗口 1280×800 / 1920×1080 两档下，列表与详情不重叠、不出现横向滚动；正文行宽 ≤ 80 字符；hover / focus 态在鼠标下可见。
- 性能：冷启动到列表可交互 ≤ 2s（本机）；1000 条聊天记录的会话滚动掉帧率与手机端同等水平（用 `hitrace` 抽帧）。
- 无障碍：全部可点击控件有 `accessibilityText`；纯键盘可完成「打开会话 → 输入 → 发送」；Tab 焦点顺序与视觉顺序一致。

### B. 全功能 PC 客户端

在 A 之上，把「电脑」当成一种新设备角色：

1. `packages/protocol/src/mobile-access.ts` 从「手机白名单」扩成「按设备类的能力表」；`packages/core/src/rpc-server.ts` 的检查逻辑相应改，`mobile-store.ts` 存设备类。
2. 放开并实现 UI：终端（xterm 等价物 / ArkUI 自绘）、文件树与 diff、git 操作、模型与 MCP 设置、技能库。
3. 风险不在代码量，而在**产品边界**：`docs/MOBILE.md` 把「手机能调用什么」当成产品裁剪而非安全边界，一旦给 PC 全量能力，这条线要重新画。

**工期**：只做「会话 + 任务 + 终端 + diff + 设置」约 6～10 周；追平桌面端（浏览器、来源自动化、频道、宠物……）不现实，也没必要。

### C. 一体化主机（PC 自己跑 Agent）

技术上是**能演示**的——本机就是证据：HAP 沙箱里能跑 Node、能 `exec` 别的 ELF、能开 PTY。但把 Antumi 塞进去，会依次撞上：

| 障碍 | 说明 |
|---|---|
| 界面 | 不能跑 Electron。ArkUI 重写 = 9.7 万行渲染层；或 ArkWeb + 把渲染层塞进 WebView，但要 shim 掉 preload 那套 IPC（托盘、壁纸、桌面宠物、文件对话框、`WebContentsView` 浏览器标签页……），其中一部分在 ArkWeb 里没有对应物 |
| 体积 | node + git + busybox + 各 Agent CLI，几百 MB 起，且要自己管升级 |
| Agent 的安装与执行 | Agent 是 npm 装的 CLI，等于「应用下载并执行代码」，商店审核基本过不去；只能走现在这条「未签名 HAP + 自己签名 + 开发者模式」的路 |
| 文件权限 | 沙箱只能自由读写自己的目录与用户授权目录，而 Antumi 的前提是「任意项目目录 + git worktree」。这一条与产品核心冲突 |
| 内置浏览器 | 桌面端靠 Electron 的 `WebContentsView` + playwright-core 驱动 Chromium，HAP 里没有等价物，这块功能只能砍 |
| 分发与维护 | 与 Electron 桌面端长期分叉，两套 UI、两套安装链路 |

上表是当时的可行性评估。内置浏览器现已实现：ArkWeb 页面层承载桌面渲染层，标签页与线路协议同桌面端一致，见 [packages/harmony-pc/README.md](../packages/harmony-pc/README.md)。

**结论**：值得做一个 2 周的技术验证（能不能在 HAP 里起 core、配对、跑一个 Agent），但**不适合作为第一步产品**。

## 5. 建议路线

1. **M0（1～2 天）**：在装 DevEco 的机器上给 `module.json5` 加 `2in1`，打包装到 MateBook，看是否以 PC 窗口正常运行、能配对读聊天。（顺带验证：系统是否允许「手机包」在 PC 上兼容运行——若允许，现有 HAP 今天就能装上用。）
2. **M1（约 2～3 周）**：窗口 / 键鼠 / 宽屏布局，达到第 4 节那四条判据。
3. **M2（2～3 周，可选）**：桌面化布局（侧栏 + 详情 + 多窗口 + 快捷键）。
4. **M3（可选）**：B 路线的角色扩展；或先做 C 的 2 周技术验证再决定。

## 6. 需要拍板的两件事

1. **主机在哪**：有没有一台常开的电脑（Mac / Windows / Linux / NAS）跑 Antumi 桌面端？有 → A 就够用；没有 → A 只能当遥控器，得认真评估 C。
2. **要什么程度的 PC 版**：「能日常看会话、回消息」的伴侣（A），还是「在 PC 上替代桌面端」（B/C）。

这两条定了，才值得写任务包（`dwguard_spec`）和派发。
