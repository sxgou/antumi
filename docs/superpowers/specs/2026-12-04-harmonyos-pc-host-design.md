# 鸿蒙 PC 一体化主机（方案一）设计

> 状态：待批准。批准后进入 writing-plans，在此之前不写产品代码。
> 日期：2026-12-04
> 前置材料：`docs/HARMONY-PC.md`（第一轮评估，本文修正其中平台事实并接续其结论）

## 1. 意图

在 HarmonyOS PC（2in1）上安装一个 Antumi HAP，**这台 PC 自己就是主机**：core、daemon、git、Agent CLI 全部跑在 HAP 内，界面与 Windows / macOS 桌面端是同一套。不是手机端那样的遥控器，也不需要另一台常开的电脑。

用户已经选定：

- 分发：**先给开发者和开源用户**，侧载、自签名 HAP，不上架。
- 架构：**方案一**——ArkWeb 承载现有桌面渲染层，HAP 内跑 Node 主机。
- 运行时：**复用用户已有的 harmonybrew 工具链**（node、git、Agent CLI），HAP 不重复打包这些大件。

成功的样子：在一台 2in1 设备上装好 HAP，新建任务，claude / codex / opencode 在项目目录里跑起来，聊天、终端、diff、git、设置都能用；窗口关掉后 Agent 仍在跑；升级只需重新侧载 HAP。

## 2. 目标 / 非目标 / 反目标

### 目标

- 一台鸿蒙 PC 独立完成 Antumi 的全部核心工作，无外部主机。
- 与桌面端**共用渲染层源码**，不出现第二套 UI。
- 支持 claude（npm/Node）、codex（OHOS ELF）、opencode（OHOS ELF）三类 Agent 的发现、运行、用量显示；运行时来自 harmonybrew。
- 终端可用：daemon 的 PTY 在鸿蒙上真实工作。
- 项目目录在用户 home 下，git worktree、diff、文件浏览可读写。
- 可重复打包：在装有 DevEco / SDK 的机器上一条命令产出 HAP，发布到 GitHub Releases。
- 后台常驻：关闭窗口后 Agent 继续运行（受第 5.9 节限制）。

### 非目标（v1 明确不做）

- AppGallery 上架、企业分发、自动更新。
- Electron 内置浏览器标签页（第二阶段，见 5.10）；聊天里的链接交给系统浏览器。
- 桌面宠物、壁纸、托盘、面板窗口、请求弹窗、WSL / SSH 远程后端、多窗口。
- 手机配对体验的适配（core 的手机网关保留原样，不作为 PC 版卖点）。
- 自带 Node / git / npm / Agent 运行时。v1 依赖用户已安装的 harmonybrew；自带运行时留给以后面向非开发者的模式。

### 反目标（即使技术上跑通也算失败）

- 变成一个只能连远程 core 的瘦客户端。
- 在鸿蒙上分叉一套 ArkUI 界面，长期维护两份 UI。
- 在 HAP 里重复打包用户已经用 harmonybrew 管理好的 Node / git / Agent。
- 让应用自己下载并执行任意代码。Agent 由用户自己的包管理器安装，应用只检测、调用与显示版本。
- 破坏现有进程边界（core 无 Electron、原生模块只在 daemon）。

## 3. 约束与事实

### 3.1 设备与构建链

- 目标：HarmonyOS 7.0（OpenHarmony 7.0.0.130），API 26，`deviceType = 2in1`。
- 本机取证（修正 `docs/HARMONY-PC.md` 第 3 节）：`hdc`、`java`、OpenHarmony SDK / 命令行工具在机（`/data/service/hnp/hmos-clt.org`），现有手机 HAP 已在这台 2in1 上安装并启动。因此“不能在鸿蒙 PC 上构建”的结论不成立；但正式发布仍建议在装 DevEco Studio 的机器上打包、签名。
- 仓库 CI 没有 HarmonyOS 流水线。v1 不追求自动构建 HAP：维护者在本地打包并上传 release 资产，脚本保证可重复。
- 侧载签名是现实门槛：他人用发布者个人证书签的 HAP 通常无法直接安装，开源用户可以自己用 DevEco 自动签名。发布物因此是“源码 + 打包脚本 + 可选的自签名 HAP”，文档写清步骤。

### 3.2 权限与可访问路径

来自设备上的 `PermissionDefinitions.json`：

| 权限 | 授权方式 | 级别 | 用途 |
|---|---|---|---|
| `ohos.permission.INTERNET` | system_grant | normal | core / daemon / Agent 的本机回环与网络 |
| `ohos.permission.READ_WRITE_DOCUMENTS_DIRECTORY` | user_grant | normal | 项目目录（默认工作区） |
| `ohos.permission.READ_WRITE_DOWNLOAD_DIRECTORY` | user_grant | normal | 可选，导入/导出 |
| `ohos.permission.READ_WRITE_DESKTOP_DIRECTORY` | user_grant | system_basic，`provisionBypassForSideload: true` | 可选，桌面目录作项目 |
| `ohos.permission.KEEP_BACKGROUND_RUNNING` | system_grant | normal | 长时任务 |
| `ohos.permission.ACCESS_USER_FULL_DISK` | manual_settings | system_basic，`provisionBypassForSideload: true`，仅 2in1，API 22+ | 读 `~/.harmonybrew`，读写 `~/.antumi` 与 home 下的项目目录 |

- 应用能自由读写自己的沙箱（`/data/storage/el2/base/haps/entry/files`），用户授权的文档/下载/桌面目录按真实路径访问。
- 普通权限（文档/下载/桌面）覆盖不到 `~/.harmonybrew`，也覆盖不到 home 根目录。`ACCESS_USER_FULL_DISK` 是唯一覆盖用户盘全量的权限：API 22 起、仅 2in1、`manual_settings`——不能弹窗申请，必须用 `openPermissionOnSetting` 把用户送到系统设置里手动打开；`provisionBypassForSideload` 允许侧载包声明 system_basic。
- 即便权限到位，**能否从 `/storage/Users/...` 直接 exec 仍是未知数**：`/storage/Users` 挂载为 `nosuid`（只影响 setuid，不禁止 exec），但 SELinux 是否允许第三方应用域执行用户盘文件尚未验证。harmonybrew 的 node 现在能跑，是因为 hishell 是高权限终端，不能证明普通 HAP 同样可以。M0 必须实测；不行则退到“读 brew、复制到沙箱再执行”。
- 拿到全盘权限后，工作区可以是 home 下任意目录；未授权时只能走系统文件选择器，v1 把它当作准备页的强制步骤。
- 手机端 HAP 与 PC HAP 是两个应用形态；同一 bundle 名会互相覆盖，PC 包使用独立 bundleName。

### 3.3 现有代码的可复用面（关键可行性依据）

- **渲染层已经是 Web 客户端**：`resolveCoreEndpoint()` 在无 `window.antumi` 时读 `?port=&token=`，`connectRpc` 只依赖标准 `WebSocket`。所以 ArkWeb 可以原样加载桌面渲染层。
- **桌面桥是逐能力可选的**：`desktop-bridge.ts` 用 `window.antumi?.xxx` 和 `canXxx()` 判断能力；Electron 专有能力缺失时降级为普通浏览器模式。
- **后端可打成纯 ESM**：`scripts/bundle-backend.mjs` 已把 daemon、core、MCP、两个 gateway 打成单文件，唯一外部原生依赖是 `node-pty`。
- **core 以 `ANTUMI_HOME` 定位数据目录**，并在 `home/core.json` 写端点；桌面 main 通过启动环境变量控制它。HAP 内可以照搬这套约定。
- **这些 ELF 在设备上能运行**：Node 24、git、codex、opencode 已在本机 hishell 中跑过；Python 的 PTY 可分配，用户自己的 TerminalPro 已用 C++ NAPI 实现 forkpty。第三方 HAP 能否直接 exec 用户盘上的 ELF 仍待 M0 验证（见 3.2）。

### 3.4 体积

运行时与 Agent 不打包：HAP 只含渲染层、core/daemon/host 与 PTY addon，预计几十 MB。代价是 v1 强依赖用户已安装的 harmonybrew，首次启动要先引导全盘权限；Node 与 Agent 的升级由 brew 管理，应用只做检测与提示。

## 4. 方案对比

第一轮评估把路线分为 A 瘦客户端、B 全功能客户端、C 一体化主机。本设计在 C 的内部再比较三种“怎么做界面与主机”：

| 方案 | 做法 | 代价 | 结论 |
|---|---|---|---|
| **一（选定）ArkWeb + Node 主机** | 用 harmonybrew 的 Node 跑 core/daemon；ArkWeb 加载桌面渲染层；ArkTS 只做外壳 | 要重写 Electron main 的那层壳；内置浏览器推迟；强依赖 brew 与全盘权限 | **选它**。唯一能同时满足“本机跑 Agent”“同一套 UI”“不重写 9.7 万行渲染层”的路径 |
| 二 ArkUI 原生重写 | 用 ArkTS/ArkUI 重做桌面界面 | 等于重写整个桌面 UI；与 desktop 长期分叉 | 否决：工作量与维护面不可接受 |
| 三 瘦客户端 | 沿用手机端，连另一台主机 | 不满足“PC 自己跑 Agent”的意图 | 否决：用户已明确不要 |

Electron 没有官方 OpenHarmony 移植，所以“桌面端原样跑”不成立；本方案是把 Electron main 换成 ArkTS 外壳，渲染层保留。

## 5. 架构

### 5.1 进程与组件

```
HAP (entry, deviceTypes ["2in1"])
├─ EntryAbility (ArkTS)
│   ├─ 首次启动：引导全盘权限、检查 harmonybrew、解包 web/backend
│   ├─ 启动并监督 host 进程；注册 ArkWeb JavaScript 代理
│   └─ 窗口 / 后台长时任务 / 通知
├─ ArkWeb (Web 组件)
│   └─ http://127.0.0.1:<webPort>/?port=<corePort>&token=<token>
│       —— 桌面渲染层原样运行；window.antumi 由注入脚本提供
└─ Node 主机（用 ~/.harmonybrew 的 node 执行沙箱内 host.mjs）
    ├─ 静态文件服务（web/，仅回环）
    ├─ core.mjs        —— 任务 / git / 持久化，监听 127.0.0.1，写 core.json
    ├─ daemon.mjs      —— Agent 进程 + PTY
    │    └─ claude / codex / opencode（harmonybrew 安装）
    └─ git（harmonybrew，host 通过 PATH 注入）
```

边界保持不变：**原生模块只在 daemon**；core 不含 Electron；ArkTS 不写任务逻辑，只做进程、窗口、权限与系统能力。

### 5.2 仓库布局

新增 `packages/harmony-pc/`，作为独立的 HarmonyOS 工程（手机端 `packages/harmony` 不动）：

```
packages/harmony-pc/
├─ AppScope/app.json5                  # 独立 bundleName，版本跟随仓库
├─ entry/
│   ├─ src/main/module.json5           # deviceTypes ["2in1"] + 权限
│   ├─ src/main/ets/
│   │   ├─ entryability/EntryAbility.ets
│   │   ├─ pages/Index.ets             # Web 组件 + 等待/准备页
│   │   ├─ host/HostProcess.ets        # 解包、spawn、监督、读取 host.json
│   │   ├─ host/RuntimeBundle.ets      # rawfile → files 的首启解包
│   │   ├─ shell/ShellBridge.ets       # window.antumi 的系统能力实现
│   │   └─ setup/SetupPage.ets         # 进度、失败原因、重试
│   └─ src/main/resources/rawfile/
│       ├─ web/                        # 打包时生成的渲染层（gitignore）
│       └─ backend/                    # 打包时生成的 core/daemon/host/PTY addon（gitignore）
├─ native/host_spawn/                  # 可选：fork/exec harmonybrew node 的 NAPI
└─ scripts/package.mjs                 # 一键组装 + hvigorw 打包
```

- `rawfile/` 里的生成物不入库，由脚本构建并校验；运行时与 Agent 不在其中。
- `host.mjs` 是新的、很小的 entry：起静态服务、按现有 `backendToStart` 规则拉起 daemon 和 core、把 `host.json` 写到 `ANTUMI_HOME`。
- 打包脚本复用 `scripts/bundle-backend.mjs` 的 esbuild 逻辑，多产出一个 `host.mjs`；对 OHOS 的构建把 `node-pty` 替换为第 5.6 节的 PTY 实现。

### 5.3 启动序列

1. `EntryAbility.onCreate`：建立沙箱目录；读版本标记。
2. 检查 `ACCESS_USER_FULL_DISK`；未授权则显示准备页，按钮调 `openPermissionOnSetting`，用户从系统设置返回后复查。
3. 解析 harmonybrew prefix（默认 `~/.harmonybrew`，设置可改），检查 node、git；列出 claude / codex / opencode，缺失的给出 `brew install` 命令。
4. 首次启动或版本变化：把 rawfile 中的 `web/`、`backend/` 解包到 `files/`，补执行位。解包是幂等的，失败可重试。
5. 用 brew 的 node 启动 `host.mjs`（日志重定向到 `~/.antumi/logs/host.log`），轮询 `~/.antumi/host.json`（web 端口、core 端点），最长等待 20 秒。
6. `host.mjs`：启动静态服务 → 按 `backendToStart` 启动 daemon / core → 等 `core.json` → 写 `host.json`。
7. ArkTS 读取 `host.json`，加载 `http://127.0.0.1:<webPort>/?port=<corePort>&token=<token>`。
8. 渲染层按普通浏览器路径连接 core；`window.antumi` 提供外壳能力。
9. 失败时显示准备页：错误、日志位置、重试、打开日志目录（可用系统文件管理器时）。

### 5.4 渲染层如何连接到 core

- 使用**本机静态 HTTP 服务**，而不是 `resource://rawfile`：避免 rawfile 下 ES module / 相对路径 / CORS 的不确定性，也与现有“普通浏览器”路径完全一致。静态服务只绑定 `127.0.0.1`，路径规范化拒绝目录穿越。
- 端点通过查询参数传入，沿用 `resolveCoreEndpoint()` 的既有分支，渲染层不需要为鸿蒙改动。
- 静态服务不校验 token：它只提供前端代码；真正的安全边界是 core 的 token + 回环绑定。
- 端口首次分配后写入 `~/.antumi/host.json` 的 `webPort`，后续启动优先复用；只有被占用时才换新端口。origin 稳定决定 `localStorage` 里的主题、草稿、面板布局能否跨启动保留；换端口时 UI 状态重置，core 数据不受影响。
- `host.json` 是 ArkTS 与 host 之间的唯一握手文件。

### 5.5 外壳桥（`window.antumi`）

现状：桥的每个能力都被 `window.antumi?.` 或 `canXxx()` 保护，所以可以只实现子集；但 `core-endpoint.ts` 只看 `window.antumi` 是否存在，因此一旦注入就必须提供 `getCoreEndpoint`。

v1 注入的成员（ArkWeb `registerJavaScriptProxy` + 文档开始脚本）：

| 成员 | v1 行为 |
|---|---|
| `platform` | `'ohos'`（避免触发 macOS 标题栏分支） |
| `getCoreEndpoint` | 返回 `host.json` 的 core 端点 |
| `appVersion` | HAP 的 versionName |
| `pickFolder` | 系统文件选择器，返回真实路径；用户取消返回 null |
| `setTheme` / `setLanguage` | 接收并返回成功；主题由渲染层自身处理 |
| `revealFile` / `openFile` | `startAbility` 打开文件/所在目录（M2） |
| `notify` / `setBadge` / `onNotificationClick` | 通知中心 + 角标；点击通过 `runJavaScript` 回到渲染层（M2） |
| `onFullScreenChange` | 返回空订阅（非 darwin 不会被调用） |

不实现的能力（壁纸、宠物、更新、面板、浏览器、backend 位置、drop 路径）自然退化为“普通浏览器”，渲染层已有降级分支。v1 不支持把文件拖进窗口（ArkWeb 拿不到本地路径）；用选择器替代。

注意：`pickFolder` 等需要用户交互，必须走 ArkWeb 的异步代理（API 12+ 的 `asyncMethodList`），构建者需在真机确认 Promise 返回值可用。

### 5.6 PTY

- 首选：用 OHOS clang + Node 头文件编译 `node-pty`，产出 OHOS 版 `pty.node`。它是现有 daemon 唯一的原生依赖，能编译就零代码改动。
- 备选：新增 `packages/pty-ohos/`，把 TerminalPro 已验证的 `pty_bridge.cpp` 改造成 Node N-API addon，提供与 daemon 所用 node-pty 接口一致的最小面（`spawn`、`write`、`resize`、`onData`、`onExit`、`kill`、`pid`）。打包时用 esbuild 的 alias 把 `node-pty` 指向这个包。
- 无论哪条路，daemon 源码不变；PTY 之上的数据仍走现有 WebSocket 终端 RPC，渲染层用现有终端组件。

### 5.7 Agent 运行时

- 不自带 Node / git / npm / Agent。host 用 harmonybrew 的 node 执行；core 调用的 git 通过 PATH 指向 brew。
- 启动时检测：`node -v`、`git --version`，以及三个 Agent 的可执行入口（claude 是 npm 包，检测其 bin 与 brew node 的模块解析；codex、opencode 是 ELF）。
- brew 的 Node 必须带 `node:sqlite`：core 的存储层在模块加载时 import `DatabaseSync`，缺了这个模块 core 根本起不来。启动时跑一次导入检测，失败就在准备页明确报错。
- 缺失时不自动安装、不替用户改 brew 环境：准备页给出可直接复制的 `brew install ...`，用户装好后刷新。
- 执行位置：优先原地执行 brew 的 ELF；若 SELinux 阻止从 `/storage/Users` exec，把解析到的二进制复制到 `files/runtime-cache/<hash>/` 再执行，读仍来自 brew，并在 brew 版本/mtime 变化时重新复制。
- 环境由 host 统一注入：`HOME` 为用户 home（Agent 写 `~/.claude` 等配置），`ANTUMI_HOME=~/.antumi`，`PATH` = brew bin + node bin + 系统目录。core / daemon / Agent 继承。因为 `HOME` 是用户 home，`~/.gitconfig`、`~/.ssh` 与凭据助手对 git 可见；`gh` 不打包，PR 功能要求用户自己 `brew install gh` 并登录。应用不存储 git/gh 凭据；远端与 PR 入口保留，环境缺失时操作报错并提示缺什么，不隐藏入口。
- 登录：Agent 的浏览器授权回调需要系统浏览器能访问 HAP 的 `127.0.0.1` 监听；M0 验证，失败时走终端粘贴验证码或 API key 的降级路径。
- 版本随 brew，不再由应用固定；应用记录检测到的版本并在界面显示。信任边界交给 brew：执行的是用户自己安装的工具，应用不再扮演“下载并执行任意代码”的通道。
- 同时设置 `ANTUMI_MCP_JS=<backend>/mcp.mjs`，与桌面 main 的做法一致。

### 5.8 文件与项目

- 应用数据：`~/.antumi`（`ANTUMI_HOME`），与桌面端一致；卸载 HAP 不丢数据。
- 默认工作区：`~/Documents/Antumi`，首次启动创建。
- 全盘权限已授予，home 下其他目录可直接作为项目；未授予时不能运行 Agent，准备页不提供“跳过”。
- git 使用 harmonybrew 的版本与 ca 证书，PATH 注入；不打包。
- 重新侧载同 bundle 的 HAP 原地升级时，`~/.antumi` 与沙箱内 ArkWeb 存储都应保留；若签名/证书变化导致必须卸载，core 数据仍在 `~/.antumi`，只有 UI 本地状态（草稿、布局）丢失。M0 验证一次覆盖安装。

### 5.9 后台常驻与生命周期

桌面端把 core/daemon 以 detached 方式启动，关窗甚至退出 App 后 Agent 仍在跑。鸿蒙上做不到同等语义：

- entry 启动长时任务（`KEEP_BACKGROUND_RUNNING`），使窗口关闭、应用退到后台后进程不被冻结；具体任务类型与 2in1 上的实际行为由 M0 验证。
- 如果系统仍会在窗口关闭后挂起或杀死进程，退路是：保留一个最小窗口/最小化状态，明确告诉用户“窗口需保持运行”；文档如实说明，不假装常驻。
- 应用被系统杀死后，下次启动由 core 的既有 reconcile 恢复状态；当时在跑的 Agent 不会自动续跑，这与桌面端异常退出一致。
- 退出语义：窗口关闭 = 继续运行；显式“退出 Antumi”才停止 host 与子进程。系统没有托盘，v1 通过应用菜单提供退出项。

### 5.10 内置浏览器（推迟）

桌面端的内置浏览器由 Electron main 持有 `WebContentsView`，core 通过回环 WebSocket 连到 browser host。HAP 里：

- ArkWeb 可以承担标签页的渲染，但 browser host 协议、标签管理、CDP 代理需要重新实现，且要把 core 的标签策略接到 ArkTS。
- v1 不做：聊天中出现的链接用系统浏览器打开；需要页面上下文的场景显示为不可用。
- M3 再评估：node host 复用现有 browser host 的 WS 协议，ArkTS 通过桥实现标签的创建/关闭/导航/边界，这是可行但工作量明确的独立项目。

### 5.11 更新与分发

- 发布物：GitHub Release 附源码、打包脚本说明、可选的自签名 HAP。用户自己用 DevEco 自动签名安装。
- 应用内不自动安装 HAP（系统不允许普通应用静默自升级），v1 只检查版本并提示“下载后重新侧载”。`updateState` 等桥能力不实现，更新入口不出现。
- 版本号跟随仓库 `CHANGELOG.md`；用户可见变化写一行 `### 新功能`（例如「提供鸿蒙 PC 版：PC 本机运行 Agent，与桌面端同一界面」）。

### 5.12 聊天里的图片与文件预览

桌面端用 `antumi-preview://` 等自定义协议，由 Electron main 直接读文件。ArkWeb 没有等价协议：

- 普通聊天与文件区域的图片（`ChatMarkdown`、`FileMarkdown`、`FileImage`、`FileEditor`）在 v1 必须能显示，否则截图类对话会大面积破图。
- 实现二选一，M0 后定：ArkWeb 注册并拦截 `antumi-preview://`（渲染层零改动）；或 host 增加带每次运行随机 token 的 `/preview` 端点，并在渲染层把 `previewUrl()` 的基址换成桥提供的地址（唯一允许的渲染层小改）。
- Agent 预览、内联可视化、插件页在 v1 不做：它们都已经有桥能力缺失时的降级文案（不可用 / 升级），不会出现死按钮。M3 再评估。

## 6. 里程碑

### M0 技术验证（3–5 天，可抛弃）

目的：把五个未知数变成结论，再决定是否继续。

1. **权限 + 读取**：最小 HAP 声明 `ACCESS_USER_FULL_DISK`，`openPermissionOnSetting` 后能列、读 `~/.harmonybrew` 与其 node 二进制。
2. **Node 主机 + exec**：用 brew 的 node 执行沙箱内 `host.mjs`，跑起 `core.mjs`，写出 `core.json`，ArkWeb 能连上并渲染看板。若无法从 `/storage/Users` 执行，验证“复制到沙箱再执行”的退路。
3. **PTY**：编译 node-pty 或接入 TerminalPro 的 addon，终端 RPC 能跑 `ls` / 交互 shell。
4. **后台**：关窗后 Agent 继续运行 10 分钟以上；记录系统行为。
5. **文件**：`~/Documents/Antumi` 读写、选择器返回路径、以真实路径完成一次 git 操作。
6. **登录与覆盖安装**：系统浏览器能完成一次 Agent 登录回调；重新侧载同 bundle 后 `~/.antumi` 与 ArkWeb 本地状态保留。

判据：权限或 exec 任一不过 → harmonybrew 模式不成立，回到设计选择“自带运行时”；PTY 或后台不过 → 分别评估“换 addon”或“窗口常开”的降级方案；登录回调不过 → 确认终端粘贴验证码的降级路径；其余全过 → 进入 M1。

### M1 主机可用（约 3–4 周）

- 打包脚本：renderer + backend 组装 HAP，checksum 校验，一条命令出包。
- 首启解包、权限引导、运行时与 Agent 检测、`brew install` 提示、失败重试。
- host 监督 core/daemon，崩溃自动重启；日志、退出、`host.json` 握手；稳定 webPort。
- 聊天与文件图片预览（5.12）。
- Git：本地提交、分支、diff 可用；push 与 PR 在用户的 SSH / `gh` 就绪时可用，否则报错提示。
- 验收：一台已装 harmonybrew（node 含 `node:sqlite`、git、claude）、并授予全盘权限的设备，安装后能建任务并让 claude 完成一次修改；重启应用后历史与设置仍在。

### M2 桌面化外壳（约 3–4 周）

- `window.antumi` 子集：文件夹选择、打开/定位文件、通知与角标、版本显示。
- 窗口标题、最小尺寸、键盘快捷键、文件拖入替代方案、终端字体与滚动。
- 补齐“普通浏览器模式”下会消失的入口，确保不出现死按钮。
- 验收：纯键鼠完成“新建项目 → 新建任务 → 运行 → 查看 diff → 合并”；通知在窗口关闭时可达。

### M3 可选

- 内置浏览器标签页；Agent 预览、内联可视化、插件页；面板窗口；手机作为副屏的配对体验；多窗口。
- 性能优化：首次启动、终端吞吐、长时间运行内存。

## 7. 关键判断（我做的决定）

1. **渲染层用本机 HTTP 静态服务**，不用 rawfile scheme 直载：标准 origin，模块与相对路径行为可预期，且复用现有普通浏览器路径。
2. **只实现 `window.antumi` 子集**，不伪造完整 Electron 桥；缺失能力走渲染层已有的降级分支。
3. **运行时与 Agent 都用 harmonybrew，HAP 不打包**；应用只检测与提示，版本随 brew 走。
4. **PTY 优先编译 node-pty，备选移植 TerminalPro 的 addon**；daemon 的业务代码不动。
5. **内置浏览器推迟到 M3**；v1 用系统浏览器。
6. **后台常驻以长时任务为目标，窗口常开为退路**；不承诺桌面端的 detached 语义。
7. **发布以源码 + 自签名 HAP 为主**；不做应用内自动更新。
8. **新增独立包 `packages/harmony-pc`**，手机端包不参与。
9. **`ANTUMI_HOME` 放 `~/.antumi`**，与桌面端一致，卸载 HAP 不丢数据。
10. **先原地执行 brew 的 ELF，失败则复制到沙箱执行**；读始终来自 brew。
11. **全盘权限是强制前置**，没有“跳过”的降级路径，否则 Agent 跑不起来。
12. **webPort 持久化**，换取主题、草稿、布局跨启动保留；端口冲突时才回退动态端口，代价是那次启动 UI 状态重置。
13. **v1 只做普通聊天/文件图片预览**；Agent 预览、内联可视化、插件页推迟到 M3，它们已有降级文案。
14. **远端 Git 按环境可用**：本地 git 全功能；push / PR 用用户自己的 SSH 与 brew 安装的 `gh`，缺失时报错提示，应用不存凭据。

## 8. 留给构建者

- `ACCESS_USER_FULL_DISK` 的声明写法、侧载 ACL 校验、`openPermissionOnSetting` 的返回与返回应用后的复查。
- `/storage/Users` 上的 SELinux exec 结论；不行时复制二进制到沙箱的策略、brew 升级后的失效检测。
- ArkTS 如何 fork/exec harmonybrew 的 ELF：优先 NAPI（TerminalPro 先例），其次系统 child process 能力；需给出真机结论。
- harmonybrew prefix 发现（默认 `~/.harmonybrew`、`HOMEBREW_PREFIX`、`opt/node@N` 多版本），以及用户的 brew 环境不完整时的提示。
- claude 作为 npm 包在 brew node 下的模块解析与 bin 入口；`HOME` / `ANTUMI_HOME` 注入后 Agent 写 `~/.claude` 等配置。
- ArkWeb 异步代理（Promise 返回）、文档开始脚本注入、`ws://127.0.0.1` 与 CSP 的实际行为。
- ArkWeb 能否注册并拦截 `antumi-preview://`；不能时 `/preview` 端点的 token 方案与 `previewUrl()` 的基址改法。
- 系统浏览器访问 HAP `127.0.0.1` 回调的可行性，以及失败时的粘贴验证码降级。
- 重新侧载同 bundle、重签后的覆盖安装行为：沙箱与 `~/.antumi` 是否都保留。
- 文件选择器的持久授权能否稳定转换为 core 可用的真实路径；不能时的 UI 降级。
- 长时任务在 2in1 关窗后的真实行为与所需任务类型。
- node-pty 的 OHOS 编译参数，或 pty_bridge 改造的接口细节。
- 权限未授予、brew 缺失、Agent 未安装三种首启状态的准备页与文案。
- 首启解包的性能与进度设计；HAP 体积控制（strip、压缩）。
- 单实例、崩溃循环上限、日志轮转、端口冲突重试。
- 桌面端 `loginShellPath` 在鸿蒙上的失败路径：确保 core/daemon 始终使用 host 注入的 PATH，而不是尝试登录 shell。
- 终端字体、输入法组合、Ctrl+C 等快捷键在 ArkWeb 中的表现。
