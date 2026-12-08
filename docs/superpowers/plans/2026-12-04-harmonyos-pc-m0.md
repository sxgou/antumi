# 鸿蒙 PC 一体化主机 M0 技术验证 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 2in1 真机上把设计文档 M0 的五个未知数变成结论：全盘权限可读 harmonybrew、沙箱内 host 能用 brew 的 node 拉起 core 并让 ArkWeb 连上、PTY 可用、关窗后 Agent 继续跑、文件/登录/覆盖安装可用。

**Architecture:** 新增 `packages/harmony-pc/`：ArkTS 外壳（EntryAbility + ArkWeb + NAPI 进程启动）解包 rawfile 中的渲染层与后端，用 `~/.harmonybrew/bin/node` 启动 `host.mjs`；host 在回环上提供静态站点，按现有 `backendToStart` 规则拉起 daemon/core，并把 `{ webPort, core }` 写进 `~/.antumi/host.json` 供 ArkTS 读取。M0 的每个验证结论写入 `packages/harmony-pc/M0.md`。

**Tech Stack:** HarmonyOS 7.0 / API 26 / ArkTS / ArkWeb / hvigor；Node 26（harmonybrew）；TypeScript + vitest（host 逻辑）；C++ N-API（进程启动、PTY）；esbuild（后端打包）。

**Spec:** `docs/superpowers/specs/2026-12-04-harmonyos-pc-host-design.md`

## Global Constraints

- 目标 API 26，`compatibleSdkVersion = "26.0.0"`，`runtimeOS = "OpenHarmony"`，`deviceTypes = ["2in1"]`，bundleName `app.antumi.pc`（与手机包 `app.antumi.harmony` 不同，不能互相覆盖）。
- 原生模块只在 daemon；core 不得 import Electron；ArkTS 不写任务逻辑。
- core 只绑定 `127.0.0.1`，token 只来自 `core.json`；Agent 命令是 argv 数组，前半段固定、`--` 后接 prompt，永不经过 shell。
- 不打包 node / git / Agent：一律用 `~/.harmonybrew` 里用户已安装的版本；应用只检测、调用、显示。
- `ANTUMI_HOME` = `~/.antumi`；`HOME` = 用户 home；PATH = brew bin + 系统目录，由 host 注入并向下继承。
- 不存储 git / gh / 签名凭据；`packages/harmony-pc/` 里不得出现 keystore、口令或 `signingConfigs` 的具体值。
- ArkWeb 页面只从 `http://127.0.0.1:<webPort>` 加载；`window.antumi` 只实现设计 5.5 的子集。
- 测试与代码按仓库风格：注释简短说明 why；文件名用概念名，不用 `utils` / `helpers`；`pnpm typecheck && pnpm test` 必须通过（设备相关验证除外，见各任务）。
- 提交遵循 AGENTS.md：只有用户要求提交时才执行各任务的 Commit 步；否则保留工作区改动并跳过提交。
- M0 是验证性质，不写 `CHANGELOG.md`；结论只进 `packages/harmony-pc/M0.md`。

## Review Focus

- 请求路径含 `..` 或 `%2e%2e` 时必须留在 web 根内，绝不能读到根外文件（Task 1 的目录穿越测试）。
- 读取 `host.json` 时若 host 正在重写文件，读者只能看到旧的完整内容或 `null`，不能看到半截 JSON（Task 1 的损坏文件测试、Task 2 的写入时机）。
- 第二次启动应用时，已运行的 daemon/core 不应被重复拉起（Task 2 的重复启动测试）。
- 首选 web 端口被别的进程占用时启动不能失败，必须换端口并在完整写完后才暴露 `host.json`（Task 1 的端口占用测试）。
- core 超时未应答时必须给出明确错误与日志位置，而不是空白窗口（Task 2 的超时测试、Task 6 的准备页验证）。

---

## 文件结构

```
packages/harmony-pc/
├─ package.json                  # @antumi/harmony-pc；typecheck/test/bundle 脚本
├─ tsconfig.json                 # 只覆盖 src/**/*.ts（ArkTS 由 hvigor 编译）
├─ M0.md                         # 验证结论表，逐任务追加
├─ src/host/
│   ├─ static-server.ts          # 回环静态站点、端口复用
│   ├─ host-file.ts              # ~/.antumi/host.json 的原子读写
│   ├─ start-backend.ts          # backendToStart + core.json 等待
│   ├─ start-host.ts             # 组合：静态站点 → 后端 → host.json
│   ├─ host-main.ts              # 被 brew node 执行的最小入口
│   ├─ static-server.test.ts
│   ├─ host-file.test.ts
│   ├─ start-backend.test.ts
│   ├─ start-host.test.ts
│   └─ fixtures/{daemon-stub.mjs,core-stub.mjs}
├─ packages/pty-ohos/            # 见 Task 5；此包在仓库顶层
├─ scripts/
│   ├─ backend-entries.mjs       # 从 desktop 的 bundle-backend 抽出的入口表（放 desktop/scripts）
│   ├─ bundle-backend-ohos.mjs   # 为 OHOS 打 daemon/core/host + pty.node
│   └─ package.mjs               # 组装 rawfile（web + backend），交给 hvigor
├─ entry/src/main/
│   ├─ module.json5
│   ├─ cpp/                      # host_spawn N-API
│   └─ resources/rawfile/        # web/、backend/（生成，gitignore）
│   └─ ets/
│       ├─ entryability/EntryAbility.ets
│       ├─ pages/Index.ets
│       ├─ host/RuntimeBundle.ets
│       ├─ host/HostProcess.ets
│       ├─ host/Background.ets
│       ├─ shell/ShellBridge.ets
│       ├─ shell/Folders.ets
│       └─ setup/SetupPage.ets
└─ AppScope/app.json5, build-profile.json5, hvigorfile.ts, oh-package.json5
```

`packages/pty-ohos/` 是独立包（spec 5.6 的备选路径），因为 Node addon 的构建与 HAP 无关。

---

### Task 1: host 静态站点与握手文件

**Files:**
- Create: `packages/harmony-pc/package.json`, `packages/harmony-pc/tsconfig.json`
- Create: `packages/harmony-pc/src/host/static-server.ts`
- Create: `packages/harmony-pc/src/host/host-file.ts`
- Test: `packages/harmony-pc/src/host/static-server.test.ts`
- Test: `packages/harmony-pc/src/host/host-file.test.ts`

**Interfaces:**
- Consumes: `CoreEndpoint`（`@antumi/protocol`）。
- Produces:
  - `export type HostFile = { webPort: number; core: CoreEndpoint }`
  - `export function readHostFile(home?: string): Promise<HostFile | null>`
  - `export function writeHostFile(file: HostFile, home?: string): Promise<void>`
  - `export function createStaticServer(root: string): http.Server`
  - `export function listenWeb(root: string, preferredPort?: number): Promise<{ server: http.Server; port: number }>`
  - `export function webUrl(port: number, core: CoreEndpoint): string`

- [ ] **Step 1: 写失败测试**

`static-server.test.ts`：在临时目录建 `index.html`（内容 `hello`）、`assets/app.js`、`assets/app.css`，根外同级的 `secret.txt`（内容 `secret`）。启动 `listenWeb(root)`，断言：

```ts
expect((await fetch(`${base}/`)).headers.get('content-type')).toContain('text/html')
expect((await fetch(`${base}/assets/app.js`)).headers.get('content-type')).toContain('text/javascript')
expect((await fetch(`${base}/assets/app.css`)).headers.get('content-type')).toContain('text/css')
const missing = await fetch(`${base}/nope`)
expect(missing.status).toBe(404)
const traversal = await fetch(`${base}/..%2f..%2fsecret.txt`)
expect(traversal.status).toBe(404)
expect(await traversal.text()).not.toContain('secret')
const head = await fetch(`${base}/`, { method: 'HEAD' })
expect(head.status).toBe(200)
expect(await head.text()).toBe('')
```

端口测试：`const a = await listenWeb(root); const b = await listenWeb(root, a.port)` → `b.port !== a.port`，两个都能取到 `/`。

`host-file.test.ts`：每次用独立的临时 home（绝不落到真实 `~/.antumi`），`writeHostFile({ webPort: 1234, core: { port: 5678, token: 't', pid: 1, protocolVersion: 1 } }, home)` 后 `readHostFile(home)` 相等；直接往 `<home>/host.json` 写入 `not json` 后 `readHostFile(home)` 返回 `null`；POSIX 下 `statSync(<home>/host.json).mode & 0o777 === 0o600`；写入后目录里没有 `.tmp` 残留。

所有启动服务器的测试在 `finally` / `afterEach` 里 `server.close()`，否则 vitest 不退出。

- [ ] **Step 2: 运行并确认失败**

Run: `pnpm vitest run packages/harmony-pc/src/host/static-server.test.ts packages/harmony-pc/src/host/host-file.test.ts`
Expected: FAIL，模块/函数不存在。

- [ ] **Step 3: 实现**

`package.json`：name `@antumi/harmony-pc`，private，`type: "module"`，scripts `typecheck: "tsc -p tsconfig.json"`；devDependencies `@antumi/protocol: workspace:*`、`@types/node: catalog:`、`typescript: catalog:`、`vitest: catalog:`、`esbuild: 0.25.12`。`tsconfig.json` 仿 `packages/harmony/tsconfig.json`：`extends: "../../tsconfig.base.json"`，`include: ["src/**/*.ts"]`，不含 `entry/`（ArkTS 由 hvigor 编译）。

`static-server.ts`：只接受 GET/HEAD（其余 405）；`const base = path.resolve(root)`；用 `new URL(req.url, 'http://x')` 取 pathname，`decodeURIComponent`，`path.normalize(path.join(base, decoded))`，再断言结果以 `base + path.sep` 开头（`/` 特判为 `index.html`），否则 404；目录请求 404（`/` 除外）；`createReadStream` 输出；`Content-Type` 覆盖 `.html .js .css .json .svg .png .jpg .ico .woff2 .map`；统一 `Cache-Control: no-store`。`listenWeb` 绑定 `127.0.0.1`，先试 `preferredPort`，监听失败（任意 listen error）再试 `0`。

`host-file.ts`：路径 `antumiPaths(home).home + '/host.json'`；`writeHostFile` 先 `mkdir(home, { recursive: true, mode: 0o700 })`，写 `<file>.<random>.tmp`（`mode: 0o600`）再 `rename`；`readHostFile` 解析 JSON，用 `CoreEndpoint.safeParse` 校验 `core`、`typeof webPort === 'number'`，失败返回 `null`。

`webUrl(port, core)` 返回 `` `http://127.0.0.1:${port}/?port=${core.port}&token=${encodeURIComponent(core.token)}` ``。

- [ ] **Step 4: 运行并确认通过**

Run: `pnpm vitest run packages/harmony-pc/src/host/static-server.test.ts packages/harmony-pc/src/host/host-file.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add packages/harmony-pc
git commit -m "feat(harmony-pc): serve the renderer and write the host handshake file"
```

---

### Task 2: host 编排（拉起 daemon/core、写 host.json）

**Files:**
- Create: `packages/harmony-pc/src/host/start-backend.ts`
- Create: `packages/harmony-pc/src/host/start-host.ts`
- Create: `packages/harmony-pc/src/host/host-main.ts`
- Create: `packages/harmony-pc/src/host/fixtures/daemon.mjs`
- Create: `packages/harmony-pc/src/host/fixtures/core.mjs`
- Test: `packages/harmony-pc/src/host/start-backend.test.ts`
- Test: `packages/harmony-pc/src/host/start-host.test.ts`

**Interfaces:**
- Consumes: Task 1 的 `listenWeb`、`writeHostFile`、`webUrl`；`backendToStart`、`runningCore`、`antumiPaths`（`@antumi/protocol/node`）。
- Produces:
  - `export type BackendName = 'daemon' | 'core'`
  - `export type Launch = (name: BackendName) => void`
  - `export function backendEnv(home: string, backendDir: string, base?: NodeJS.ProcessEnv): NodeJS.ProcessEnv`
  - `export async function startBackend(options: { version: string; home: string; launch: Launch; timeoutMs?: number }): Promise<CoreEndpoint>`
  - `export type HostOptions = { version: string; home: string; webRoot: string; backendDir: string; preferredWebPort?: number; extraEnv?: NodeJS.ProcessEnv }`
  - `export async function startHost(options: HostOptions): Promise<{ url: string; close: () => Promise<void> }>`

- [ ] **Step 1: 写失败测试与 stub**

`fixtures/daemon.mjs`（文件名必须与 `startHost` 拼出的 `${name}.mjs` 一致）：在 `process.env.STUB_DAEMON_SOCKET` 上 `net.createServer`；按行解析请求，`info` 回 `{"id":1,"result":{"version":process.env.STUB_VERSION}}`，`retire` 回 `{"id":1,"result":{"retired":false,"live":0}}`；启动时向 `process.env.STUB_SPAWN_LOG` 追加 `daemon\n`。

`fixtures/core.mjs`：`http.createServer` 监听 0，端口就绪后把 `{ port, token: 'stub', pid: process.pid, protocolVersion: Number(process.env.STUB_PROTOCOL_VERSION), version: process.env.STUB_VERSION }` 写到 `process.env.STUB_CORE_FILE`；启动时向 spawn 日志追加 `core\n`。

`STUB_VERSION` 必须等于传给 `startHost` 的 `version`（两者都用 `'0.0.0-m0'`）：否则 `backendToStart` 视旧 core 需要替换，第二次启动会杀掉并重起，重复启动断言不成立。`STUB_CORE_FILE` 用 `antumiPaths(home).coreEndpoint`，`STUB_DAEMON_SOCKET` 用 `antumiPaths(home).daemonSocket`。

`start-host.test.ts` 用临时 home、`STUB_*` 环境变量经 `extraEnv` 传入 `startHost`；断言：

```ts
const host = await startHost({ version: '0.0.0-m0', home, webRoot, backendDir: fixtures, extraEnv })
const file = await waitForHostFile(home)
expect(file?.core.token).toBe('stub')
expect(spawnLog()).toBe('daemon\ncore\n')
const site = await fetch(host.url)
expect(site.status).toBe(200)

const second = await startHost({ ...same })
await settle()
expect(spawnLog()).toBe('daemon\ncore\n') // 没有重复拉起
await Promise.all([host.close(), second.close()])
```

`start-backend.test.ts` 只测：`launch` 空实现、`timeoutMs: 300` 时 `startBackend` 拒绝，错误消息匹配 `/did not answer/`。上面的集成断言全部属于 `start-host.test.ts`（spawn 日志、重复启动、静态站点）。

- [ ] **Step 2: 运行并确认失败**

Run: `pnpm vitest run packages/harmony-pc/src/host/start-backend.test.ts packages/harmony-pc/src/host/start-host.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

`startBackend`：`const plan = await backendToStart(options.version, options.home)`，依次 `options.launch(name)`；`startBackend` 不接触路径与进程，环境由调用方的 `launch` 闭合携带（`startHost` 用 `backendEnv` 构造）。随后每 200ms 调 `runningCore(options.home)`，超时抛 `new Error(\`core did not answer within ${timeoutMs}ms\`)`。

`backendEnv`：`{ ...base, ANTUMI_HOME: home, ANTUMI_MCP_JS: join(backendDir, 'mcp.mjs'), ANTUMI_PTY_BINDING: join(backendDir, 'pty.node') }`；不覆盖调用方给的 PATH/HOME。

`startHost`：
1. `const { server, port } = await listenWeb(options.webRoot, options.preferredWebPort)`。
2. 记录 `children: number[]`；`launch` 打开 `<home>/logs/<name>.log`（`mkdir` 0700），`spawn(process.execPath, [join(backendDir, `${name}.mjs`)], { env, detached: true, stdio: ['ignore', log, log] })`，`unref()` 并记 pid。
3. `const core = await startBackend({ version, home, launch })`，env 用 `backendEnv(home, backendDir, { ...process.env, ...options.extraEnv })`。
4. `await writeHostFile({ webPort: port, core }, home)`（core 就绪后才写，读者永远看到完整文件）。
5. 返回 `{ url: webUrl(port, core), close }`；`close` 对每个 pid `process.kill(pid, 'SIGTERM')` 并 `server.close()`。

`host-main.ts`：从 `ANTUMI_HOME`、`ANTUMI_WEB_ROOT`、`ANTUMI_BACKEND_DIR`、`ANTUMI_VERSION`、`ANTUMI_WEB_PORT` 读配置；直接调用时 `startHost` 并 `console.log(url)`；`SIGTERM`/`SIGINT` 调 `close`。

- [ ] **Step 4: 运行并确认通过**

Run: `pnpm vitest run packages/harmony-pc/src/host`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add packages/harmony-pc
git commit -m "feat(harmony-pc): start the backend and publish the host handshake"
```

---

### Task 3: 最小 2in1 HAP，装机运行

**Files:**
- Create: `packages/harmony-pc/AppScope/app.json5`
- Create: `packages/harmony-pc/build-profile.json5`
- Create: `packages/harmony-pc/hvigorfile.ts`
- Create: `packages/harmony-pc/oh-package.json5`
- Create: `packages/harmony-pc/entry/build-profile.json5`
- Create: `packages/harmony-pc/entry/hvigorfile.ts`
- Create: `packages/harmony-pc/entry/oh-package.json5`
- Create: `packages/harmony-pc/entry/src/main/module.json5`
- Create: `packages/harmony-pc/entry/src/main/ets/entryability/EntryAbility.ets`
- Create: `packages/harmony-pc/entry/src/main/ets/pages/Index.ets`
- Copy: `packages/harmony/AppScope/resources/**`（`element/string.json` 的 `app_name`、`media/layered_image.json` 与 `background.png`/`foreground.png`，图标沿用）
- Copy: `packages/harmony/entry/src/main/resources/base/media/{start_icon.png,agent_*.svg}`（图标资源）
- Copy: `packages/harmony/entry/src/main/resources/base/element/{string.json,color.json}`（`EntryAbility_*` 文案与 `start_window_background`）
- Create: `packages/harmony-pc/entry/src/main/resources/base/profile/main_pages.json`
- Create: `packages/harmony-pc/.gitignore`

**Interfaces:**
- Produces: bundleName `app.antumi.pc`；文件名约定 `entry-default-signed.hap`；后续任务都在这套工程里加文件。

**先决条件（用户在 DevEco Studio 中完成，不写入仓库）：** 用 DevEco 打开 `packages/harmony-pc`，Project Structure → Signing Configs 勾选 “Automatically generate signature”，使 `build-profile.json5` 的 `signingConfigs` 非空。若用户不愿在此机签名，任务停在这里并报告阻塞，不要复制其他项目的签名材料。

- [ ] **Step 1: 写工程骨架**

`AppScope/app.json5`：`bundleName: "app.antumi.pc"`，`versionName: "0.0.0-m0"`，`versionCode: 1`，icon/label 引用资源。`build-profile.json5`：与 `packages/harmony` 相同的 products 结构，`compatibleSdkVersion/targetSdkVersion/compileSdkVersion` 均为 `"26.0.0"`，`runtimeOS: "OpenHarmony"`，`signingConfigs: []`（由 DevEco 填）。`oh-package.json5` 用 `modelVersion: "6.0.0"`。

`entry/src/main/module.json5`：`deviceTypes: ["2in1"]`，`requestPermissions` 先只放 `INTERNET`；abilities 与 `packages/harmony` 同构（`launchType: "singleton"`）。

`Index.ets` 显示 `Antumi PC · M0`，`EntryAbility.onWindowStageCreate` 调 `windowStage.loadContent('pages/Index')`，并 `getMainWindowSync().resize(1280, 800)`。

`.gitignore`：`local.properties`、`.hvigor/`、`build/`、`entry/build/`、`signing/`、`*.hap`、`entry/src/main/resources/rawfile/web/`、`entry/src/main/resources/rawfile/backend/`。

- [ ] **Step 2: 构建**

Run（在 `packages/harmony-pc`）：

```bash
/data/service/hnp/hmos-clt.org/hmos-clt_1.0.0/hvigor/bin/hvigorw assembleHap --mode module -p product=default -p module=entry@default -p buildMode=debug --no-daemon
```

Expected: `BUILD SUCCESSFUL`，产出 `entry/build/default/outputs/default/entry-default-signed.hap`（若只有 unsigned，说明签名未配置，回到先决条件）。

- [ ] **Step 3: 安装并启动**

Run: `hdc install -r entry/build/default/outputs/default/entry-default-signed.hap`
Run: `hdc shell aa start -a EntryAbility -b app.antumi.pc`
Expected: 设备上出现 1280×800 窗口，显示 `Antumi PC · M0`。

- [ ] **Step 4: 记录**

在 `packages/harmony-pc/M0.md` 建表，追加行：`权限/构建安装 | hvigorw assembleHap + hdc install | 窗口正常、deviceType 2in1 | PASS | 继续`。

- [ ] **Step 5: Commit**

```bash
git add packages/harmony-pc
git commit -m "build(harmony-pc): scaffold the 2in1 HAP"
```

---

### Task 4: 全盘权限、读 brew、原生 spawn 与 exec 结论

**Files:**
- Modify: `packages/harmony-pc/entry/src/main/module.json5`
- Create: `packages/harmony-pc/entry/src/main/cpp/CMakeLists.txt`
- Create: `packages/harmony-pc/entry/src/main/cpp/src/host_spawn.cpp`
- Create: `packages/harmony-pc/entry/src/main/cpp/types/libhost_spawn/index.d.ts`
- Create: `packages/harmony-pc/entry/src/main/cpp/types/libhost_spawn/oh-package.json5`
- Modify: `packages/harmony-pc/entry/build-profile.json5`
- Modify: `packages/harmony-pc/entry/oh-package.json5`
- Create: `packages/harmony-pc/entry/src/main/ets/setup/FullDisk.ets`
- Create: `packages/harmony-pc/entry/src/main/ets/setup/BrewProbe.ets`
- Modify: `packages/harmony-pc/entry/src/main/ets/pages/Index.ets`
- Modify: `packages/harmony-pc/M0.md`

**Interfaces:**
- Produces:
  - ArkTS `FullDisk.ets`: `export function fullDiskGranted(context: common.UIAbilityContext): boolean`、`export async function openFullDiskSettings(context): Promise<boolean>`。
  - ArkTS `BrewProbe.ets`: `export function brewPrefix(): string`（默认 `` `${userHome()}/.harmonybrew` ``）、`export function userHome(): string`、`export async function readCellar(): Promise<string[]>`、`export async function probeExec(nodePath: string, outFile: string, sandboxDir: string): Promise<{ exec: 'in-place' | 'copied' | 'denied'; sqlite: boolean | null }>`。
  - N-API `libhost_spawn.so`: `export function spawnDetached(execPath: string, args: string[], cwd: string, envJson: string, logPath: string): number`。

- [ ] **Step 1: 声明权限**

`module.json5` 的 `requestPermissions` 增加：

```json5
{ "name": "ohos.permission.ACCESS_USER_FULL_DISK", "reason": "$string:full_disk_reason", "usedScene": { "abilities": ["EntryAbility"], "when": "inuse" } },
{ "name": "ohos.permission.READ_WRITE_DOCUMENTS_DIRECTORY", "reason": "$string:documents_reason", "usedScene": { "abilities": ["EntryAbility"], "when": "inuse" } },
{ "name": "ohos.permission.KEEP_BACKGROUND_RUNNING" }
```

在 `resources/base/element/string.json` 增加两条 reason 文案（中文：申请全盘权限以读取 harmonybrew 与项目目录）。

- [ ] **Step 2: 原生 addon**

`CMakeLists.txt` 沿用 TerminalPro 的做法：`cmake_minimum_required(VERSION 3.5)`，`project(host_spawn)`，`add_library(host_spawn SHARED src/host_spawn.cpp)`，`target_link_libraries(host_spawn PUBLIC libace_napi.z.so)`。`host_spawn.cpp`：注册 `spawnDetached`；解析 5 个参数（envJson 用 `napi_json_parse` 或简化为手写 `KEY=VALUE\n` 切分）；`fork()` 后子进程 `setsid()`、打开 `logPath` 覆盖 0/1/2、`chdir(cwd)`、`execve(execPath, argv, envp)`，失败 `_exit(127)`；父进程返回 pid。

`entry/build-profile.json5` 增加 `"buildOption": { "externalNativeOptions": { "path": "./src/main/cpp/CMakeLists.txt", "abiFilters": ["arm64-v8a"] } }`；`entry/oh-package.json5` 依赖 `"libhost_spawn.so": "file:./src/main/cpp/types/libhost_spawn"`，其 `oh-package.json5` 为 `{ "name": "libhost_spawn.so", "types": "./index.d.ts", "version": "1.0.0" }`。

- [ ] **Step 3: 权限与读取探针 UI**

`FullDisk.ets`：`abilityAccessCtrl.createAtManager().checkAccessTokenSync(tokenId, 'ohos.permission.ACCESS_USER_FULL_DISK')`；tokenId 取自 `bundleManager.getBundleInfoForSelfSync(GET_BUNDLE_INFO_WITH_APPLICATION).appInfo.accessTokenId`；申请用 `atManager.openPermissionOnSetting(context, 'ohos.permission.ACCESS_USER_FULL_DISK')`，返回后重新检查。

`BrewProbe.ets`：`readCellar` 用 `fs.listFileSync(`${brewPrefix()}/Cellar`)`；`probeExec` 先尝试 `spawnDetached(nodePath, ['-e', 'let s="no"; try { require("node:sqlite"); s="yes" } catch {} require("fs").writeFileSync(process.argv[1], s)', outFile], sandboxDir, JSON.stringify({ HOME: userHome(), PATH: ... }), logPath)`，轮询 `outFile` 出现 `yes`/`no` 即 `{ exec: 'in-place', sqlite: text === 'yes' }`；没有文件说明 exec 被拒，把 `node` 复制到 `sandboxDir/runtime-cache/node` 再试，成功 `{ exec: 'copied', sqlite }`；仍失败 `{ exec: 'denied', sqlite: null }`。`sqlite` 单独记录：brew 的 node 太旧时 exec 正常但 core 起不来，这是两种不同结论。

`Index.ets` 增加两个按钮：「授予全盘权限」调 `openFullDiskSettings`；「读取 harmonybrew」调 `readCellar` 并显示前 20 项与 `probeExec` 结果。

- [ ] **Step 4: 真机验证**

Run: 重新 `hvigorw assembleHap` + `hdc install -r` + 启动；点按钮，确认系统设置能打开全盘权限、返回后读到 `Cellar`、`probeExec` 返回 `in-place` 或 `copied`，并记下 `sqlite`。

在 `M0.md` 追加两行：
- `权限+读取 | openPermissionOnSetting + listFile(Cellar) | <观察> | PASS/FAIL | 继续/回退自带运行时`
- `exec | spawnDetached(brew node) | <in-place/copied/denied> · sqlite=<yes/no> | ... | 原地执行/复制执行；sqlite=no 时提示升级 brew node`

- [ ] **Step 5: Commit**

```bash
git add packages/harmony-pc
git commit -m "feat(harmony-pc): request full-disk access and spawn harmonybrew processes"
```

---

### Task 5: PTY addon

**Files:**
- Create: `packages/pty-ohos/package.json`
- Create: `packages/pty-ohos/tsconfig.json`
- Create: `packages/pty-ohos/CMakeLists.txt`
- Create: `packages/pty-ohos/src/pty_bridge.cpp`
- Create: `packages/pty-ohos/src/binding.ts`（JS 侧 shim，打包时由 esbuild 内联）
- Create: `packages/pty-ohos/src/binding.test.ts`

**Interfaces:**
- Consumes: `node-pty` 在 daemon 中的最小面（`packages/daemon/src/pty-session.ts`）：`spawn(file, args, { cwd, cols, rows, env })`，返回 `{ pid, onData(cb), onExit(cb: ({ exitCode }) => void), write(data), resize(cols, rows), kill(signal?) }`。
- Produces: `export type PtyBinding = { connect(...): { fd: number; pid: number }; write(fd, data): void; resize(fd, cols, rows): void; close(fd): void }`；`export function createPty(native: PtyBinding): { spawn: PtySpawn }`；`export function spawn(file: string, args: string[], options: PtyOptions): PtyProcess`，用 `process.env.ANTUMI_PTY_BINDING` 或 `./build/pty.node`（`createRequire(import.meta.url)`）加载原生模块。

- [ ] **Step 1: 写 shim 的失败测试**

`binding.test.ts` 用假 binding 断言映射：

```ts
import { vi } from 'vitest'

let data: (s: string) => void = () => {}
let exited: (code: number) => void = () => {}
const native = {
  connect: (_f: string, _a: string[], _c: string, _co: number, _ro: number, _e: string, onData: (s: string) => void, onExit: (c: number) => void) => {
    data = onData; exited = onExit; return { fd: 7, pid: 42 }
  },
  write: vi.fn(), resize: vi.fn(), close: vi.fn()
}
const pty = createPty(native).spawn('/bin/sh', ['-c', 'echo hi'], { cwd: '/tmp', cols: 80, rows: 24, env: { A: '1' } })
const seen: string[] = []; const codes: number[] = []
pty.onData((s) => seen.push(s)); pty.onExit(({ exitCode }) => codes.push(exitCode))
data('hi'); exited(0)
pty.write('x'); pty.resize(100, 40); pty.kill()
expect(pty.pid).toBe(42)
expect(seen).toEqual(['hi']); expect(codes).toEqual([0])
expect(native.write).toHaveBeenCalledWith(7, 'x')
expect(native.resize).toHaveBeenCalledWith(7, 100, 40)
expect(native.close).toHaveBeenCalledWith(7)
```

- [ ] **Step 2: 运行并确认失败**

Run: `pnpm vitest run packages/pty-ohos/src/binding.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现 shim 与原生**

`package.json`：name `@antumi/pty-ohos`，private，`type: "module"`，scripts `typecheck: "tsc -p tsconfig.json"`；devDependencies `@types/node: catalog:`、`typescript: catalog:`、`vitest: catalog:`。`tsconfig.json` 仿 `packages/harmony/tsconfig.json`：`extends: "../../tsconfig.base.json"`，`include: ["src/**/*.ts"]`（C++ 不在内）。

`src/binding.ts`：`createPty` 返回的对象把 `connect` 的 `onData/onExit` 回调登记到数组（一次 spawn 可能有多个监听）；`kill(signal)` 统一调 `close(fd)`（M0 只支持关闭）；`spawn` 用 `createRequire(import.meta.url)` 加载 `process.env.ANTUMI_PTY_BINDING ?? new URL('../build/pty.node', import.meta.url).pathname`，没有 binding 时抛 `Error('pty binding not found: <path>')`；`env` 对象序列化为 `KEY=VALUE\n`。必须具名导出 `spawn`（daemon 用 `import * as pty from 'node-pty'`）；`options` 接受并忽略 node-pty 多出来的 `name` 与 `useConptyDll`。

`binding.cpp`：导出 `connect(file, args, cwd, cols, rows, envJson, onData, onExit) -> { fd, pid }`、`write(fd, data)`、`resize(fd, cols, rows)`、`close(fd)`；线程安全函数回调与 `uv_async` 由 `pty_bridge.cpp` 提供。`pty_bridge.cpp` 从 TerminalPro 的 `pty_bridge.cpp` 移植 `posix_openpt`/`grantpt`/`unlockpt`、`TIOCSWINSZ`、`fork`+`setsid`+`TIOCSCTTY`、`dup2`、`execvp`；环境用 `envJson` 解析出的 `KEY=VALUE`，并补 `TERM=xterm-256color`。

`CMakeLists.txt`：用 `node_api.h`（`-DNODE_INCLUDE=...`，默认 `~/.harmonybrew/Cellar/node/26.13.1/include/node`），产出 `pty.node`（`PREFIX ""`、`SUFFIX ".node"`）。

构建：

```bash
cmake -S packages/pty-ohos -B packages/pty-ohos/build \
  -DCMAKE_TOOLCHAIN_FILE=~/.harmonybrew/Cellar/ohos-sdk/26.0.0.18/native/build/cmake/ohos.toolchain.cmake \
  -DOHOS_ARCH=arm64-v8a -DOHOS_PLATFORM=OHOS
cmake --build packages/pty-ohos/build
```

Expected: 生成 `packages/pty-ohos/build/pty.node`。

- [ ] **Step 4: 真机加载验证**

先用 esbuild 把 shim 打成单文件 CJS：

```bash
npx esbuild packages/pty-ohos/src/binding.ts --bundle --platform=node --format=cjs --outfile=/tmp/pty-shim.cjs
```

把 `pty.node` 与 `/tmp/pty-shim.cjs` 复制到沙箱，探针脚本 `probe.cjs`：

```js
const { spawn } = require(process.env.ANTUMI_PTY_SHIM)
const p = spawn('/bin/sh', ['-c', 'printf hello'], { cwd: '/', cols: 80, rows: 24, env: { ...process.env } })
let out = ''
p.onData((s) => { out += s })
p.onExit(({ exitCode }) => require('node:fs').writeFileSync(process.argv[2], `${exitCode}:${out}`))
```

用 Task 4 的 `spawnDetached` 以 brew node 运行，设置 `ANTUMI_PTY_BINDING`、`ANTUMI_PTY_SHIM`，确认输出 `0:hello`。若直接编译 node-pty 可行，改为构建 node-pty 并在 `M0.md` 记录；否则记录 shim 路径。

在 `M0.md` 追加：`PTY | pty.node + sh | exitCode:hello | PASS | 使用 pty-ohos shim`。

- [ ] **Step 5: Commit**

```bash
git add packages/pty-ohos
git commit -m "feat(pty-ohos): a Node PTY binding for HarmonyOS"
```

---

### Task 6: 打包渲染层与后端，ArkWeb 端到端

**Files:**
- Create: `packages/desktop/scripts/backend-entries.mjs`
- Modify: `packages/desktop/scripts/bundle-backend.mjs`
- Test: `packages/desktop/scripts/backend-entries.test.mjs`
- Create: `packages/harmony-pc/scripts/bundle-backend-ohos.mjs`
- Create: `packages/harmony-pc/scripts/package.mjs`
- Create: `packages/harmony-pc/entry/src/main/ets/host/RuntimeBundle.ets`
- Create: `packages/harmony-pc/entry/src/main/ets/host/HostProcess.ets`
- Create: `packages/harmony-pc/entry/src/main/ets/shell/ShellBridge.ets`
- Create: `packages/harmony-pc/entry/src/main/ets/setup/SetupPage.ets`
- Modify: `packages/harmony-pc/entry/src/main/ets/pages/Index.ets`
- Modify: `packages/harmony-pc/M0.md`

**Interfaces:**
- Consumes: Task 1–5 的 host、`pty.node`、`spawnDetached`、`fullDiskGranted`、`brewPrefix`。
- Produces ArkTS:
  - `RuntimeBundle.ensure(context: common.Context, version: string): Promise<string>` 返回解包后的 runtime 目录（内含 `web/`、`backend/`）。
  - `HostProcess.start(context, runtimeDir, home, preferredWebPort): Promise<{ webPort: number; core: CoreEndpoint }>`；`HostProcess.stop(): void`。
  - `ShellBridge` 类：`getCoreEndpoint(): CoreEndpoint | null`（唯一同步方法）、`appVersion(): Promise<string>`、`pickFolder(defaultPath?: string, title?: string): Promise<string | null>`、`setTheme(theme: string): Promise<void>`、`setLanguage(locale: string): Promise<void>`。

- [ ] **Step 1: 抽出后端入口表（带测试）**

`backend-entries.mjs` 导出 `BACKEND_ENTRIES`（当前 `bundle-backend.mjs` 中的 name/entry 对，除 `forLinuxBackend` 两项外全部）。`backend-entries.test.mjs` 断言包含 `daemon`、`core`、`mcp`，且每个 entry 文件存在。修改 `bundle-backend.mjs` 循环 `BACKEND_ENTRIES`，行为不变。

Run: `pnpm vitest run packages/desktop/scripts/backend-entries.test.mjs` → 先 FAIL 后 PASS。

- [ ] **Step 2: OHOS 打包**

`bundle-backend-ohos.mjs`：对 `BACKEND_ENTRIES` 用 esbuild 打包到 `packages/harmony-pc/out/backend/*.mjs`（`platform: 'node'`、`format: 'esm'`、`target: 'node22'`、banner 注入 `createRequire`、`alias: { 'node-pty': path.join(repo, 'packages/pty-ohos/src/binding.ts') }`，绝对路径以免相对解析错误）；另打 `src/host/host-main.ts → out/backend/host.mjs`；复制 `packages/pty-ohos/build/pty.node → out/backend/pty.node`。

`package.mjs`：`pnpm --filter @antumi/desktop run build` 后把 `packages/desktop/out/renderer/**` 复制到 `out/web/`；再运行 `bundle-backend-ohos.mjs`；把 `out/web`、`out/backend` 复制到 `entry/src/main/resources/rawfile/{web,backend}`；输出文件数量与总大小。

Run: `node packages/harmony-pc/scripts/package.mjs`
Expected: `rawfile/web/index.html` 与 `rawfile/backend/{host,core,daemon,mcp}.mjs`、`pty.node` 存在。

- [ ] **Step 3: 先用 hishell 验证 host**

Run（设置临时 home 避免污染真实数据）：

```bash
ANTUMI_HOME=/tmp/antumi-m0 ANTUMI_WEB_ROOT=$PWD/packages/harmony-pc/out/web \
ANTUMI_BACKEND_DIR=$PWD/packages/harmony-pc/out/backend ANTUMI_VERSION=0.0.0-m0 \
ANTUMI_PTY_BINDING=$PWD/packages/harmony-pc/out/backend/pty.node \
~/.harmonybrew/bin/node packages/harmony-pc/out/backend/host.mjs
```

Expected: 打印 `http://127.0.0.1:<port>/?port=<corePort>&token=…`；`curl <url>` 返回 `index.html`；`/tmp/antumi-m0/core.json` 存在。

- [ ] **Step 4: ArkTS 外壳**

`RuntimeBundle`：用 `resourceManager.getRawFileList('web')`/`'backend'` 递归列文件，`getRawFileContentSync` 写入 `context.filesDir + '/runtime/'`；版本标记 `runtime/.version` 等于 `version` 时跳过。

`HostProcess`：计算 home（`userHome()` 取 `environment.getUserDocumentDir()` 的父目录）、`ANTUMI_HOME=home+'/.antumi'`；用 `spawnDetached(brewPrefix()+'/bin/node', [runtimeDir+'/backend/host.mjs'], home, envJson, home+'/.antumi/logs/host.log')`；每 300ms 读 `~/.antumi/host.json`，20 秒超时抛错并附日志路径。

`ShellBridge`：`getCoreEndpoint` 返回 `HostProcess` 记下的端点；`pickFolder` 用 `picker.DocumentViewPicker`（Task 8 完成持久化，这里先返回 `FileUri(uri).path`）；`setTheme`/`setLanguage` resolve。

`Index.ets`：全盘权限未授予 → `SetupPage`；已授予 → `ensure` → `start` → 构造 `ShellBridge`。`Web({ src: '', controller })` 与声明式 `javaScriptOnDocumentStart: [{ script: 'window.antumi = {...}' }]`；在 `onControllerAttached` 里先 `controller.registerJavaScriptProxy({ object: bridge, name: 'native', methodList: ['getCoreEndpoint'], asyncMethodList: ['appVersion','setTheme','setLanguage','pickFolder'] })`，再 `controller.loadUrl(url)`——代理注册必须先于页面加载，否则文档开始脚本拿到的是空对象。`javaScriptOnDocumentStart` 的脚本为：

```js
window.antumi = {
  platform: 'ohos',
  appVersion: () => native.appVersion(),
  getCoreEndpoint: () => native.getCoreEndpoint(),
  pickFolder: (p, t) => native.pickFolder(p, t),
  setTheme: (t) => native.setTheme(t),
  setLanguage: (l) => native.setLanguage(l),
  onFullScreenChange: () => () => {}
}
```

页面本身仍由 `host.json` 的 `webPort` 决定，`loadUrl` 使用 `HostProcess.start` 返回的地址。

- [ ] **Step 5: 端到端验证**

重新打包 HAP 并安装启动。Expected: ArkWeb 显示桌面端看板；`hdc shell` 能看到 brew node 进程与 `core.json`。

在 `M0.md` 追加：`host+core+ArkWeb | 安装启动 | 看板渲染 | PASS | 继续`。

- [ ] **Step 6: Commit**

```bash
git add packages/harmony-pc packages/desktop/scripts
git commit -m "feat(harmony-pc): run the renderer and backend inside the HAP"
```

---

### Task 7: 后台常驻

**Files:**
- Create: `packages/harmony-pc/entry/src/main/ets/host/Background.ets`
- Modify: `packages/harmony-pc/entry/src/main/ets/entryability/EntryAbility.ets`
- Modify: `packages/harmony-pc/entry/src/main/ets/pages/Index.ets`
- Modify: `packages/harmony-pc/M0.md`

**Interfaces:**
- Produces: `export async function keepRunning(context: common.UIAbilityContext): Promise<boolean>`；`export async function stopKeepingRunning(context): Promise<void>`。

- [ ] **Step 1: 实现长时任务**

`Background.ets`：`wantAgent.getWantAgent({ wants: [{ bundleName: 'app.antumi.pc', abilityName: 'EntryAbility' }], actionType: wantAgent.OperationType.START_ABILITY, requestCode: 0 })`；`backgroundTaskManager.startBackgroundRunning(context, BackgroundMode.MULTI_DEVICE_CONNECTION, wantAgent)`；失败时记录错误并返回 `false`（不重试风暴）。`EntryAbility.onWindowStageCreate` 成功后调用；`onDestroy` 调 `stopBackgroundRunning`。

- [ ] **Step 2: 真机验证**

在应用内启动一个每 5 秒写时间戳的长任务（终端里跑 `sh -c 'while true; do date >> ~/antumi-m0-tick.log; sleep 5; done'`，或在宿主机用 core 建一个长时间运行的 Agent）。关闭窗口 / 切到后台 10 分钟，重启应用后查看日志是否连续。

在 `M0.md` 追加：`后台 | 关窗 10 分钟 | <进程是否存活/是否连续写日志> | PASS/FAIL | 长时任务或窗口常开`。

- [ ] **Step 3: Commit**

```bash
git add packages/harmony-pc
git commit -m "feat(harmony-pc): keep the host running in the background"
```

---

### Task 8: 文件、git、登录回调、预览与覆盖安装

**Files:**
- Create: `packages/harmony-pc/entry/src/main/ets/shell/Folders.ets`
- Modify: `packages/harmony-pc/entry/src/main/ets/shell/ShellBridge.ets`
- Create: `packages/harmony-pc/entry/src/main/ets/host/PreviewScheme.ets`
- Modify: `packages/harmony-pc/M0.md`

**Interfaces:**
- Produces: `export async function pickFolder(context: common.Context): Promise<string | null>`（选择器 + `fileShare.persistPermission` + 返回真实路径）；`export function registerPreviewInterceptor(controller: WebviewController): void`（M0 探针，记录 ArkWeb 是否拦截自定义 scheme）。

- [ ] **Step 1: 文件夹与真实路径**

`Folders.ets`：`new picker.DocumentViewPicker(context)`，`DocumentSelectOptions` 设 `selectMode = DocumentSelectMode.FOLDER`；选中的 URI 用 `fileShare.persistPermission([{ uri, operationMode: READ|WRITE }])` 持久化；`new fileUri.FileUri(uri).path` 转真实路径。`ShellBridge.pickFolder` 改为调用它。

- [ ] **Step 2: 文件与 git 真机验证**

在准备页/设置里加三个临时按钮（M0 用，M1 移除）：
1. 建 `~/Documents/Antumi` 并写读 `probe.txt`。
2. 选择该目录，显示返回路径。
3. 用 `spawnDetached(brewPrefix()+'/bin/git', ['-C', 路径, 'status', '--porcelain'], 路径, env, 日志)` 跑一次 git，读日志确认无 `Permission denied`。

在 `M0.md` 追加：`文件/git | 选择器 + git status | <结果> | PASS/FAIL | 继续/降级`。

- [ ] **Step 3: 登录回调与预览探针**

登录：在宿主机的 core 上打开 `http://127.0.0.1:<webPort>/` 的同一回环服务，用 `startAbility({ action: 'ohos.want.action.viewData', uri: 'http://127.0.0.1:<webPort>/' })` 让系统浏览器打开；确认返回。若 `claude` 已安装，跑一次 `claude login`（或 `codex login`），观察回调能否完成；失败时记录终端粘贴验证码路径可用。

预览：注册 `onInterceptRequest`，对 `antumi-preview://file/...` 返回一张测试 PNG；用 `runJavaScript` 在页面里加载 `<img>`，确认是否成功。记录“方案 A：scheme 拦截”还是“方案 B：/preview + token”。

在 `M0.md` 追加两行。

- [ ] **Step 4: 覆盖安装**

在 ArkWeb 中写一个 `localStorage` 键；记录 `~/.antumi` 下文件数；`hdc install -r` 同一 HAP；重启应用，确认 localStorage 与 `~/.antumi` 均在。

在 `M0.md` 追加：`覆盖安装 | hdc install -r | <保留情况> | PASS/FAIL | ...`。

- [ ] **Step 5: Commit**

```bash
git add packages/harmony-pc
git commit -m "feat(harmony-pc): folders, git, login and preview probes"
```

---

### Task 9: M0 结论

**Files:**
- Modify: `packages/harmony-pc/M0.md`
- Modify: `docs/superpowers/specs/2026-12-04-harmonyos-pc-host-design.md`（仅在结论推翻了设计事实时，例如 exec 必须复制）

**Interfaces:**
- Produces: M0 判决，决定进入 M1 还是回退“自带运行时”。

- [ ] **Step 1: 汇总**

`M0.md` 顶部写一段结论：权限、exec、PTY、后台、文件、登录、预览、覆盖安装各自 PASS/FAIL 与采用方案；列出遗留风险与 M1 需要改的设计点。

- [ ] **Step 2: 对照判据**

设计文档第 6 节判据：权限或 exec 任一 FAIL → 停止 harmonybrew 模式，回到设计选择；PTY FAIL → 评估替换 addon；后台 FAIL → 窗口常开；登录 FAIL → 终端粘贴验证码；其余 PASS → 进入 M1。

- [ ] **Step 3: Commit**

```bash
git add packages/harmony-pc/M0.md docs/superpowers/specs
git commit -m "docs(harmony-pc): record the M0 verdict"
```

---

## Self-Review

**1. Spec coverage（M0 部分）**

- 权限 + 读取：Task 4。
- Node 主机 + exec：Task 4（spawn）+ Task 6（host/core/ArkWeb 端到端）。
- PTY：Task 5。
- 后台：Task 7。
- 文件：Task 8 Step 2。
- 登录与覆盖安装：Task 8 Steps 3–4。
- 预览方案二选一：Task 8 Step 3。
- 构建与安装、签名前置：Task 3。
- 不在 M0：M1–M3 的主机监督、准备页文案、窗口/快捷键、内置浏览器，另写计划。

**2. Step scan**

每个实现步骤给了签名或测试断言；没有 TBD 或“处理边界”。设备验证步骤给了命令、预期与要填的表格字段。ArkTS 代码只给结构，因为 hvigor 是唯一编译器，签名与组件 API 已由既有工程约束。

**3. Type consistency**

`HostFile` 在 Task 1 定义、Task 2 写入、Task 6 ArkTS 读取字段 `webPort`/`core`，一致。`startHost` 返回 `{ url, close }`，Task 6 的 `HostProcess` 使用同名字段。`spawnDetached` 在 Task 4 定义、Task 8 复用。`createPty` 在 Task 5 定义，daemon 只经 `node-pty` 别名使用，不改源码。

**4. Review Focus**

五条均落到测试：目录穿越（Task 1）、损坏 host.json（Task 1/2）、重复启动（Task 2）、端口占用（Task 1）、core 超时（Task 2/6）。

**5. Proportion**

计划约 330 行，与 spec 的 M0 规模相称；设备验证占主要篇幅，host 逻辑只给签名与断言。
