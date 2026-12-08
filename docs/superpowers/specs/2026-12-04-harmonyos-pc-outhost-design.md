# 鸿蒙 PC：宿主移出沙箱（方案 A）设计

> 状态：待批准。批准后进入 writing-plans，在此之前不写产品代码。
> 日期：2026-12-04
> 修订：取代 `2026-12-04-harmonyos-pc-host-design.md` 中「HAP 内启动并监督 host」的假设（§5.1、§5.3、§5.9 与 M0 判据）；渲染层、PTY、图片预览、远端 Git、分发方式均不变。修订 2 并入了构建审阅提出的 5 个问题，决定见 §7 第 6、11–14 条。
> 证据：`packages/harmony-pc/EXEC-POLICY.md`、`M0.md`，以及 2026-12-04 的官方文档查证与跨 uid 权限实测。

## 1. 意图

在 HarmonyOS PC 上，Antumi 的宿主（host / core / daemon / Agent）不再由 HAP 启动，而是作为**用户级进程**在终端里运行；HAP 只做客户端，经 `127.0.0.1` + token 连接宿主。界面仍是同一套桌面渲染层。

这样做的原因是一条硬结论：**自签名侧载 HAP 无法执行应用外的任何二进制**（实测见 EXEC-POLICY.md）。官方唯一放行机制 `executableBinaryPaths` 要求华为签发的二进制证书——仅企业开发者、每账号最多 3 个、受限开放需工单申请；HNP 没有第三方公开打包路径；公开 SDK 也没有执行外部程序的 API。与此同时，**用户级进程不受此限制**：本机实测，普通用户 shell 可直接运行 harmonybrew 的 node（v24.22.3）与 git。

成功的样子：装好 HAP、授予全盘权限后，应用把运行时导出到 `~/.antumi/runtime`，准备页显示一行终端命令；用户运行它，宿主起来并写出 `~/.antumi/host.json`，应用随即加载看板。之后建任务、跑 Agent、终端、diff、git 与桌面端一致。关掉应用，Agent 仍在宿主里继续跑。

## 2. 目标 / 非目标 / 反目标

### 目标

- 宿主以用户进程运行，Agent 与 PTY 真实工作；HAP 不再需要 exec 任何外部二进制。
- 首启流程：全盘权限 → 导出运行时 → 显示可复制的启动命令 → 等待并连接宿主。
- 应用重启、宿主已在运行时直接接上（读 `host.json` + 回环探测）。
- 宿主被重启（core 换了端口与 token）后，已打开的应用页面自动重连，不要求重开应用。
- HAP 升级后重新导出运行时，并检测宿主版本不一致，提示重启宿主。
- 关闭应用窗口不影响 Agent；重新打开即恢复界面与数据。
- 不依赖华为审批、不依赖上架。

### 非目标（本阶段不做）

- **登录自启**：先手动在终端启动。HarmonyOS PC 的用户级自启机制未查清，留作后续单独任务；文档如实写明需要保持终端窗口或手动运行。
- 由应用自动拉起宿主（平台禁止 exec，做不到）。
- 自带 Node / git / Agent 运行时（继续沿用 harmonybrew）。
- AppGallery、企业分发、应用内自动更新、内置浏览器、手机配对适配。
- 托盘、面板、多窗口、桌面宠物等桌面化外壳（沿用原设计的后置里程碑）。

### 反目标

- 退化成「只能连远程 core 的瘦客户端」。
- 在鸿蒙上分叉一套 ArkUI 界面。
- 应用尝试 exec、复制二进制到沙箱执行、或任何绕过平台策略的做法。
- 应用替用户安装/升级 harmonybrew 包、写用户的 brew 目录、存 git/gh 凭据。
- 破坏进程边界（core 不引 Electron；原生模块只在 daemon）。

## 3. 约束与事实

### 3.1 已验证

- 用户级 shell 可执行 harmonybrew 的 `node` 与 `git`（本机实测；`PATH` 含 `~/.harmonybrew/bin`）。
- 现有 `host.mjs → start-host → core/daemon` 在普通进程下可运行：M0 本机在 hishell 下验证过静态服务、`host.json`、`core.json` 握手；`pty.node` arm64 交叉编译与 shim 测试通过。
- host 的静态服务与 core 均只绑定 `127.0.0.1`；`host.json` 写在 `ANTUMI_HOME`（默认 `~/.antumi`）。
- HAP 已能以 `ACCESS_USER_FULL_DISK` 读写用户 home 的路径（M0 诊断代码已按此前提编写；真机读取 `~/.harmonybrew` 成功）。
- 本机存在三个相关 uid：应用 `20020298`、hishell（宿主/M0）`20001006`、本次 shell `20020074`。home 与 `~/.antumi` 归 `20001006`，mode `2771`（组可写，others 仅可穿越），其中已有文件为 `0660`。

### 3.2 待首个里程碑证实（设计据此成立的关键未知）

- **HAP 内的 ArkWeb 能否连到本机用户进程的 `127.0.0.1:<webPort>`（HTTP）与 `ws://127.0.0.1:<corePort>`（WebSocket）**。预期可行（`INTERNET` 权限 + 回环），但尚无真机证据。这是本方案唯一的硬前置；失败则回到方案 B/C（见 §4）。
- **跨 uid 共享是否成立（V0 门槛）**：应用能否在 `~/.antumi` 下创建 `runtime/`，宿主（用户进程）能否读；宿主写的 `host.json`，应用能否读。三 uid 与 `2771` 目录模式意味着普通的 POSIX 写权限可能不足，全盘权限是否是绕开模式的特权路径尚未证实。两个方向都要在 V0 真机确认。
- 用户终端能否以 `sh ~/.antumi/bin/antumi-host` 方式启动脚本（`sh` 在 PATH）；这决定了是否需要 exec 位。
- ArkWeb 的剪贴板与「安全上下文」行为（复制命令按钮是否可用；`127.0.0.1` 通常视为安全上下文，需确认）。

### 3.3 保持不变的平台事实

- API 26、`deviceType = 2in1`、独立 bundleName；侧载自签名分发。
- 全盘权限 `ACCESS_USER_FULL_DISK`：仅 2in1、`manual_settings`、需 `openPermissionOnSetting` 引导，仍为强制前置（读 brew、写 `~/.antumi`）。
- 目标用户是开发者/开源用户，系统里有终端（hishell / DevBox），并已安装 harmonybrew。

## 4. 方案对比

| 方案 | 做法 | 代价 | 结论 |
|---|---|---|---|
| **A 宿主移出沙箱（选定）** | host/core/daemon/agent 由用户在终端启动；HAP 是 ArkWeb 客户端，经回环 + token 连接 | 应用不能自己拉起宿主；首启多一步；需保持终端（或后续做自启） | **选它**。唯一不依赖华为审批、且本机前提已被证实的路径；Agent、PTY、git 全部可用 |
| B 远程 core | Agent 跑在服务器/另一台机器，HAP 纯客户端 | 放弃「PC 本地跑 Agent」的核心诉求，产品形态变化最大 | 否决：与用户意图相悖；仅作 A 失败时的兜底 |
| C 华为二进制证书 | 企业开发者工单申请二进制证书，用 `executableBinaryPaths` 保持应用内启动宿主 | 企业资质 + 华为审批 + 每账号 3 个 + 受限开放；开源用户无法自行复制 | 暂不选：与「自签名侧载、开源分发」冲突；可作为将来恢复一键启动的升级路径，与 A 不互斥 |

A 与现有桌面端「开发时在终端跑 host、界面连回环」的模式一致，等于把这套开发流程产品化。

## 5. 架构

### 5.1 组件与进程边界

```
终端（用户）
└─ sh ~/.antumi/bin/antumi-host
    └─ harmonybrew node  ~/.antumi/runtime/versions/<v>/backend/host.mjs
        ├─ 静态服务 web/           仅 127.0.0.1
        ├─ core.mjs                任务/git/持久化，写 ~/.antumi/core.json
        ├─ daemon.mjs              Agent 进程 + PTY（pty.node）
        │   └─ claude / codex / opencode（harmonybrew）
        └─ 写 ~/.antumi/host.json  { webPort, core: { port, token, version, ... } }

HAP (entry, 2in1)
├─ EntryAbility（权限引导、窗口）
├─ ArkWeb → http://127.0.0.1:<webPort>/?port=<corePort>&token=<token>
│   └─ 桌面渲染层原样运行；window.antumi 由代理注入（token 每次从 host.json 现读）
└─ RuntimeBundle：把 rawfile 的 web/ + backend/ 导出到
   ~/.antumi/runtime/versions/<version>/，最后更新 runtime/current
```

边界不变：原生模块只在 daemon；core 不含 Electron；ArkTS 不写任务逻辑，只做权限、导出、窗口与系统能力。

### 5.2 文件布局

- `~/.antumi/runtime/`
  - `current`：当前版本号的文本文件（tmp + rename 原子提交），内容形如 `0.22.4`
  - `versions/<version>/`
    - `.version`：同 `current` 的版本号，用于完整性确认
    - `web/`：渲染层
    - `backend/`：`host.mjs`、`core.mjs`、`daemon.mjs`、`mcp.mjs`、gateways、`pty.node`
- `~/.antumi/bin/antumi-host`：POSIX `sh` 启动脚本（应用导出时生成），启动时读 `runtime/current`
- `~/.antumi/host.json`：应用与宿主之间唯一的握手文件（**0644**，理由见 §5.8）
- `~/.antumi/` 其余数据（数据库、凭据、worktrees 等）与桌面端一致，卸载 HAP 不丢

**版本目录的意义**：升级导出时先写 `versions/<新版本>/` 临时目录再 rename，全部就绪后才更新 `current`。正在运行的宿主已经在启动时按 `current` 解析出绝对路径，后续导出不会影响它；于是「导出新运行时」与「重启宿主」可以分离，不需要先停宿主。导出完成后保留新版本与上一个版本，更旧的删除。

**权限位**：运行时是代码，不是秘密。`versions/` 下目录 `0755`、文件 `0644`，宿主（另一 uid）与任何用户进程都能读。应用能否写这个目录见 §3.2 的 V0 门槛；若应用完全无法写 `~/.antumi`，方案 A 在 V0 即不成立（备选：让用户经系统文件选择器指定目标目录，留给构建者在 V0 决定）。

### 5.3 启动序列

**首次启动 / 版本变化**

1. 应用检查全盘权限；未授予 → 准备页按钮调 `openPermissionOnSetting`，返回后复查。
2. 应用把 rawfile 中 `web/`、`backend/` 导出到 `~/.antumi/runtime/versions/<version>/`，写 `.version`，最后 tmp+rename 更新 `runtime/current`（幂等；该版本目录已完整则跳过）。
3. 应用生成 `~/.antumi/bin/antumi-host`（内容固定，见 5.7）。
4. 应用读取 `~/.antumi/host.json`：
   - 不存在或 core 不可达 → 准备页显示启动命令、复制按钮、日志位置与「重新检测」。
   - 存在但 `core.version` 与 `current` 不同 → 提示「宿主版本与界面不一致，请在终端重启 antumi-host」，不加载。
   - 存在且版本一致、可达 → 加载（见下一节）。
5. 用户在终端运行脚本；host 起静态服务、拉起 core/daemon、等 `core.json`、写 `host.json`。
6. 应用轮询 `host.json`，探测到 core 可达后加载页面。

**已有宿主在运行**

- 启动时先读 `host.json` 并做回环探测；版本一致且可达则直接加载，不显示准备页。

**宿主重启（应用页面已打开）**

- 渲染层自带的连接循环每秒重新调用 `window.antumi.getCoreEndpoint()`，因此只要桥接层每次**现读** `host.json`（不经缓存），core 换端口与 token 后页面自动重连，无需重开应用。
- 页面 URL 只在 `host.json.webPort` 变化时才重新加载（应用轮询 `host.json`，与已加载的 `webPort` 比较）；其余情况保持页面，交给渲染层重连。

**HAP 升级**

- 版本变化触发重新导出（旧宿主继续跑旧 `versions/` 目录，不受影响）→ 见上一节版本不一致提示，用户在终端重启宿主。

### 5.4 应用侧改动

- `RuntimeBundle.ets`：目标目录改为 `${home}/.antumi/runtime/versions/<version>`；导出到临时目录后 rename，最后更新 `runtime/current`；保留新版本与上一版本，更旧的删除。需先确认全盘权限与目录可写（V0）。
- `HostProcess.ets` → `HostClient.ets`：
  - 保留 `readHostFile`（读 `~/.antumi/host.json`）与 `reachable`（TCP 探测）。
  - 删除 `start` 中的 spawn 逻辑、`probeKernelExec`、`probeNativeChildExec`、`executableNode`；删除 `previousWebPort` 的应用侧端口复用语义（端口复用改由宿主负责，见 5.5）。
  - 新增 `coreEndpoint()`：每次调用现读 `host.json`，core 可达则返回端点，否则 `null`（不缓存）。
  - 新增 `waitForHost(timeoutMs)`：轮询 `host.json` + 探测 core 可达，返回端点或超时。
- `ShellBridge.ets`：`getCoreEndpoint()` 改为委托 `HostClient.coreEndpoint()`（现读），不再缓存。
- `Index.ets`：bootstrap 改为「导出运行时 → 生成脚本 → 等待/连接宿主」；准备页新增启动命令、复制、日志路径、重新检测；加载后轮询 `host.json.webPort`，变化时重新加载 ArkWeb；移除所有 M0 exec/git 探针。
- `EntryAbility.ets`：移除 `keepRunning` / `stopKeepingRunning`（Agent 已不在应用进程内，不需要长时任务）。
- 移除 C++ exec 相关物：`spawnDetached` import、`host_child.cpp`、`libhost_spawn` 的 `Main` 入口、`libprobe_exec.so`、CMake 目标、`executableBinaryPaths` 残留。保留 EXEC-POLICY.md / M0.md 作为历史记录。

### 5.5 宿主侧改动

- `host-main.ts`：
  - 允许无环境变量直接运行——`ANTUMI_HOME` 默认 `~/.antumi`；`webRoot` / `backendDir` 从模块自身位置推导（`backend/..` 与 `backend/../web`）。
  - 版本读 `backend/../.version`（与自身目录同版本，不依赖 `current`），缺失则报错退出。
  - `ANTUMI_WEB_PORT` 未设置时，读现有 `host.json` 的 `webPort` 作为首选端口（`listenWeb` 已被占用时回退临时端口）。
  - 把该版本传给 `startBackend`，避免 `backendToStart` 因版本不同轮换一个刚启动的 core。
- `start-host.ts` / `start-backend.ts` / 静态服务：不改；仍以 `process.execPath`（brew node）拉起 core/daemon。
- `host.json` 中的 `core.version` 由 core 写入（现有行为），应用用它和 `current` 比较。

### 5.6 权限

- `ohos.permission.ACCESS_USER_FULL_DISK`（读 brew、读写 `~/.antumi`）——强制。
- `ohos.permission.INTERNET`（回环 HTTP/WS）——必须。
- 移除 `KEEP_BACKGROUND_RUNNING` 与 `backgroundModes`（不再由应用持有长时任务）。

### 5.7 启动脚本

`~/.antumi/bin/antumi-host`，POSIX sh，无秘密：

```sh
#!/bin/sh
# Starts the Antumi host as a user process; keep this terminal open or run it in a background tab.
set -e
RUNTIME="$HOME/.antumi/runtime"
VERSION=$(cat "$RUNTIME/current" 2>/dev/null || true)
if [ -z "$VERSION" ]; then
  echo "Antumi runtime is not exported yet. Open the Antumi app first." >&2
  exit 1
fi
NODE="${ANTUMI_NODE:-$HOME/.harmonybrew/bin/node}"
[ -x "$NODE" ] || NODE="$HOME/.harmonybrew/opt/node@24/bin/node"
ANTUMI_HOME="$HOME/.antumi" exec "$NODE" "$RUNTIME/versions/$VERSION/backend/host.mjs"
```

调用方式 `sh ~/.antumi/bin/antumi-host`，不依赖脚本 exec 位。node 路径按 brew prefix 探测（`HOMEBREW_PREFIX`、`opt/node@N`、`bin/node` 符号链接），缺失时打印 `brew install node` 提示。

### 5.8 安全

- 信任模型与桌面端一致：core 只绑回环，token 在 `~/.antumi/host.json`。**与桌面端的唯一偏离**：文件为 `0644` 而非 `0600`——应用是与用户不同的 uid，用 `0600` 时普通 POSIX 权限下读不到（全盘权限是否绕开模式尚未证实，V0 复测；若证实可读，可改回 0600）。`0644` 意味着同机其他用户的进程也能读到 token 并连上 core。在个人 PC 上同机用户即用户本人，与 Windows/macOS 版的「同一用户可读」实际等价；多用户机器上这是已知的、可接受的小暴露，首版接受。
- 应用不校验静态服务（它只提供前端代码）；安全边界是 core 的 token。
- 应用不存 git/gh/Agent 凭据；Agent 使用用户自己的 `~/.claude`、`~/.ssh`、`~/.gitconfig`。
- 启动脚本不含 token、不含密码。

### 5.9 生命周期

- 关闭应用窗口：宿主与 Agent 不受影响（与桌面端一致）。
- 退出应用：仅关闭客户端。
- 停止宿主：在它的终端 Ctrl+C；core/daemon 由 host 的 signal 处理关闭（现有 `close()`）。
- 宿主崩溃：应用探测不到 core，显示准备页与重启命令；core 下次启动按既有 reconcile 恢复状态，当时运行的 Agent 不自动续跑（与桌面端异常退出一致）。
- 单实例：以 `host.json` + 回环探测为准；已可达则应用直接采用，不另起宿主（应用也无法另起）。

### 5.10 图片预览、登录回调、远端 Git

- 预览：沿用 ArkWeb `onInterceptRequest` 拦截 `antumi-preview://`（应用内，不依赖宿主）。
- 登录回调：应用把 `http://127.0.0.1:<webPort>/` 交给系统浏览器；宿主在用户进程内监听，回调可达。失败时保留终端粘贴验证码的降级（Agent 侧能力，原样）。
- 远端 Git：本地 git 全功能；push/PR 用用户自己的 SSH 与 brew `gh`；缺失时报错提示，不隐藏入口。宿主以用户身份运行，权限优于沙箱。

## 6. 里程碑（验证优先）

| 里程碑 | 内容 | 判据 |
|---|---|---|
| V0 导出（含跨 uid 门槛） | 应用导出运行时到 `~/.antumi/runtime/versions/<v>` 并更新 `current`，生成启动脚本；真机确认文件与权限；两个方向各演一次 | 版本目录齐全、`.version`/`current` 正确、脚本可读；**宿主（用户进程）能读导出的 `.js`；应用能读宿主写出的 `host.json`**。任一方不成立即停止方案 A |
| V1 宿主 | 终端运行 `sh ~/.antumi/bin/antumi-host`；静态服务、`host.json`、core | 用户 shell 能 curl 到页面；`host.json` 含 core 端点；`core.json` 正常；重复启动复用 webPort |
| V2 连接（关键） | HAP ArkWeb 加载 `127.0.0.1` 页面并连 core WebSocket | 看板渲染、RPC 通、无 CSP/混合内容错误 |
| V3 功能 | 建任务跑 claude、终端 PTY、diff、图片预览、登录回调 | 与桌面端一致 |
| V4 生命周期 | 关应用后 Agent 继续；重开接上；宿主重启（core 换端口/token）后页面自动重连 | 状态保留、自动重连、webPort 不变时不重载 |
| V5 升级 | 覆盖安装 HAP → 导出新 `versions/` → 提示重启宿主；旧宿主不被影响 | 版本检测正确，旧宿主运行期间新目录可写，重启后新版本生效，旧版本目录按策略清理 |

**停止条件**：V0 跨 uid 任一方向不成立 → 方案 A 不成立，回到 B/C 重新决策。V2 失败（ArkWeb 连不上本机回环）→ 方案 A 不成立；若仅 HTTP 不通而 WS 通（罕见），退到 rawfile 直载渲染层 + 回环 WS；两者都不通则按 B 处理。

## 7. 关键判断（我做的决定）

1. **运行时放 `~/.antumi/runtime`，不放应用沙箱**：宿主是另一进程，读不到沙箱；用户 home 是唯一自然共享位置。
2. **启动脚本经 `sh` 调用**：沙箱写出的文件不保证带 exec 位，`sh` 是系统可执行文件，绕开该不确定性。
3. **宿主前台运行**：首版由用户保持终端（或后台标签）；登录自启另立任务，查清机制再做。
4. **应用移除所有 exec 与原生子进程代码**：方向已定，保留只会误导；诊断记录留在 EXEC-POLICY.md。
5. **移除长时任务**：Agent 不在应用进程内，应用关窗不影响它们；避免未验证的后台行为成为依赖。
6. **版本一致性以 `host.json.core.version` 对比 `runtime/current`**：`current` 来自仓库包版本（当前 0.22.4，由导出时写入），不是 HAP 的 `versionName`（当前 `0.0.0-m0`，仅作展示，发布时再同步）。不一致即提示重启宿主，不加载旧界面。
7. **全盘权限仍为强制前置**：读 brew、写 `~/.antumi` 都依赖它。
8. **应用不自动写用户的 brew 目录**：脚本放 `~/.antumi/bin`，不污染用户包管理。
9. **现有 host/core/daemon/PTY 代码基本不动**：这次改的是「谁启动宿主」与「应用如何连接」，后端沿用。
10. **分发方式不变**：自签名侧载 HAP；宿主运行时由 HAP 自带并导出，用户无需额外下载。
11. **`host.json` 用 `0644`**：应用与宿主不同 uid，`0600` 大概率读不到；token 在个人 PC 上对同机用户可见，与桌面端「同一用户可读」等价。V0 若证实全盘权限可读 `0600`，改回 `0600`。
12. **运行时按版本目录存放 + `current` 指针**：升级导出不破坏正在运行的宿主；`current` tmp+rename 提交，保留新版本与上一版本。
13. **桥接层每次现读 `host.json`**：渲染层自带每秒重连，现读即可让页面在宿主重启（新端口、新 token）后自动接上；应用无需重启 ArkWeb，除非 `webPort` 变了。
14. **webPort 由宿主复用**：应用不再传端口；宿主读旧 `host.json` 的首选端口，`listenWeb` 自带回退，保持 `localStorage` 的 origin 稳定。

## 8. 留给构建者

- 终端命令与脚本的最终文案、node 路径探测顺序、brew 缺失时的提示。
- 从 ArkTS 写 `~/.antumi` 的实际权限行为（V0）：目录创建、失败重试与进度展示；若应用完全无法写，评估「系统文件选择器指定目标目录」这一备选。
- `waitForHost` 的轮询节奏、超时、错误分类（未授权 / 运行时未导出 / 宿主未启动 / 版本不一致）。
- ArkWeb 回环访问的 CSP、混合内容、`ws://` 行为；剪贴板复制命令的可用性与降级（可选中文本）。
- 版本检测与重启提示的 UI；宿主日志在终端直接可见，应用侧是否还需日志路径提示。
- 页面打开期间轮询 `host.json` 的节奏（webPort 变化才重载），以及重载是否会打断正在进行的操作（预期：只在宿主换端口时发生）。
- 登录回调在「宿主为用户进程」下的路径确认，以及失败降级。
- 登录自启机制的调研（独立任务，不阻塞本设计）。
- 文档：终端的必要性、如何后台运行宿主（nohup/后台标签）、如何停止、如何升级。
