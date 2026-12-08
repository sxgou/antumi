# HarmonyOS PC 宿主登录自启 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 登录桌面后宿主自动在后台启动，打开应用即可连接，不再需要先在终端运行 `sh ~/.antumi/bin/antumi-host`。

**Architecture:** 只扩展 `packages/harmony-pc/scripts/antumi-host.sh`，加两个模式：`--autostart`（探活后安静启动宿主）与 `--install-autostart`（写 `~/.config/autostart/antumi-host.desktop` 和一份世界可读的启动器副本）。应用侧只改一句提示文案。宿主自身、core、daemon 均不改。

**Tech Stack:** POSIX `sh`、Node.js、Vitest（`packages/harmony-pc` 现有测试）、ArkTS（仅文案）。

**Spec:** `docs/superpowers/specs/2026-12-05-harmonyos-pc-host-autostart-design.md`

## Global Constraints

- 自动路径绝不把宿主输出写进任何文件或终端：`--autostart` 下整个脚本 `exec >/dev/null 2>&1`。宿主标准输出含带 core token 的地址。
- 不改 `~/.antumi` 或 `~/.config` 的既有权限；只把自建目录/文件设成 `0755`（目录、副本）与 `0644`（`.desktop`）。
- 不新增锁文件、常驻进程或重试逻辑。
- 探活在启动前做：`host.json` 存在且 `127.0.0.1:webPort` 可连即视为宿主活着，什么都不做。
- 保留手动运行 `sh ~/.antumi/bin/antumi-host` 的现有行为与输出。
- 只改下列文件；仓库里已有与本任务无关的未提交改动，不要暂存或提交它们。
- Git 由用户掌控：用户未要求时，跑完测试即停，跳过 `git commit` 步骤，把改动留在工作区。
- `CHANGELOG.md` 只写一行用户可见的 `### 改进`，且仅在设备验证通过后写；不得含 token、uid 或实现细节。

## Review Focus

1. 桌面启动时 `HOME` 为空：脚本应从自身位置向上找到含 `.antumi` 的目录当 `HOME`，绝不能以 `/` 为 `ANTUMI_HOME` 启动宿主——Task 1 的「HOME unset」测试。
2. `host.json` 损坏、为空或 `webPort` 不是合法端口：探活必须失败并照常启动宿主，不能挂起或误判存活——Task 1 的「malformed state」测试。
3. `host.json` 陈旧、其端口被别的服务占用：探活会判为存活而不启动；应用显示断开，用户手动运行命令仍能恢复。这是接受的取舍——Task 1 的「already answers」测试锁住该行为。
4. 重复安装、家目录含空格：`.desktop` 内容与副本稳定，`Exec` 路径引号正确，权限每次校正——Task 2 的空格家目录测试与幂等测试。
5. 安静性：探活的 node 子进程与宿主都继承重定向；任何 node 警告也不得出现在 stdout/stderr——Task 1 断言两者均为空。

---

### Task 1: `--autostart` 模式（探活 + 安静启动）

**Files:**
- Modify: `packages/harmony-pc/scripts/antumi-host.sh`
- Test: `packages/harmony-pc/src/host/launcher.test.ts`

**Interfaces:**
- Consumes: 现有的 `ANTUMI_NODE`、`HOMEBREW_PREFIX`、`~/.antumi/runtime/current` 与 `runtime/versions/<ver>/backend/host.mjs` 约定。
- Produces: `sh antumi-host.sh --autostart`，退出码 0 = 已有宿主或不需等待（宿主已在后台启动）；退出码 1 = 安静失败。无输出。`~/.antumi/host.json` 的 `webPort` 字段是探活依据。

- [ ] **Step 1: 写失败的测试**

在 `launcher.test.ts` 的 describe 内，把 `run` 改为接受参数与环境：

```ts
function run(args: string[] = [], env: NodeJS.ProcessEnv = {}): ReturnType<typeof spawnSync> {
  return spawnSync('sh', [launcher, ...args], {
    env: { ...process.env, HOME: home, ANTUMI_NODE: process.execPath, ...env },
    encoding: 'utf8'
  })
}

function exportRuntime(hostSource: string): void {
  const version = path.join(home, '.antumi/runtime/versions/0.22.4')
  mkdirSync(path.join(version, 'backend'), { recursive: true })
  writeFileSync(path.join(home, '.antumi/runtime/current'), '0.22.4\n')
  writeFileSync(path.join(version, 'backend/host.mjs'), hostSource)
}

const MARKER_HOST = [
  "import { writeFileSync } from 'node:fs'",
  "import path from 'node:path'",
  "writeFileSync(path.join(process.env.ANTUMI_HOME, 'host-ran'), 'yes')",
  "console.log('[antumi] host listening at http://127.0.0.1:1/?token=SECRET')"
].join('\n')
```

再追加这些用例（`node:net` 的 `createServer` 也在文件顶部导入）：

```ts
it('starts quietly and passes ANTUMI_HOME', () => {
  exportRuntime(MARKER_HOST)
  const result = run(['--autostart'])
  expect(result.status).toBe(0)
  expect(result.stdout).toBe('')
  expect(result.stderr).toBe('')
  expect(readFileSync(path.join(home, '.antumi/host-ran'), 'utf8')).toBe('yes')
})

it('does nothing when a host already answers', async () => {
  const server = createServer(() => {})
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('no port')
  exportRuntime(MARKER_HOST)
  writeFileSync(path.join(home, '.antumi/host.json'), JSON.stringify({ webPort: address.port }))
  const result = run(['--autostart'])
  server.close()
  expect(result.status).toBe(0)
  expect(result.stdout).toBe('')
  expect(result.stderr).toBe('')
  expect(existsSync(path.join(home, '.antumi/host-ran'))).toBe(false)
})

it('starts when the recorded port is dead', () => {
  exportRuntime(MARKER_HOST)
  writeFileSync(path.join(home, '.antumi/host.json'), JSON.stringify({ webPort: 1 }))
  expect(run(['--autostart']).status).toBe(0)
  expect(existsSync(path.join(home, '.antumi/host-ran'))).toBe(true)
})

it('starts when host.json is malformed', () => {
  exportRuntime(MARKER_HOST)
  writeFileSync(path.join(home, '.antumi/host.json'), '{"webPort":')
  expect(run(['--autostart']).status).toBe(0)
  expect(existsSync(path.join(home, '.antumi/host-ran'))).toBe(true)
})

it('finds HOME from its own location when the desktop leaves it unset', () => {
  const copy = path.join(home, '.config/antumi-host-autostart')
  mkdirSync(path.dirname(copy), { recursive: true })
  writeFileSync(copy, readFileSync(launcher, 'utf8'))
  exportRuntime(MARKER_HOST)
  const result = spawnSync('sh', [copy, '--autostart'], {
    env: { PATH: process.env.PATH ?? '', ANTUMI_NODE: process.execPath },
    encoding: 'utf8'
  })
  expect(result.status).toBe(0)
  expect(existsSync(path.join(home, '.antumi/host-ran'))).toBe(true)
})
```

在顶部导入 `createServer`（`node:net`）、`existsSync`、`readFileSync`。

- [ ] **Step 2: 运行测试，确认失败**

Run: `node node_modules/vitest/vitest.mjs run packages/harmony-pc/src/host/launcher.test.ts`

Expected: 新增用例失败；`--autostart` 被当成未知参数或被忽略后照常启动但输出非空/未探活（如「already answers」仍写了标记文件）。

- [ ] **Step 3: 在 `antumi-host.sh` 中实现**

把文件改为（原有消息与 node/runtime 解析保留）：

```sh
#!/bin/sh
# Starts the Antumi host as a user process. Keep this terminal open, or run it in a background tab.
# --autostart: used by the login entry; starts only when no host answers, and prints nothing.
# --install-autostart: writes the login entry, then exits.
set -eu

MODE=run
case "${1:-}" in
  --autostart) MODE=autostart; exec >/dev/null 2>&1 ;;
  --install-autostart) MODE=install ;;
  "") ;;
  *) echo "Unknown option: $1" >&2; exit 2 ;;
esac

# A desktop-launched process may have no HOME; the runtime lives in the home that holds .antumi.
if [ -z "${HOME:-}" ]; then
  dir=$(cd "$(dirname "$0")" && pwd)
  while [ "$dir" != "/" ] && [ ! -d "$dir/.antumi" ]; do dir=$(dirname "$dir"); done
  HOME="$dir"
  export HOME
fi

NODE="${ANTUMI_NODE:-}"
if [ -z "$NODE" ]; then NODE="${HOMEBREW_PREFIX:-$HOME/.harmonybrew}/bin/node"; fi
if [ ! -x "$NODE" ]; then NODE="${HOMEBREW_PREFIX:-$HOME/.harmonybrew}/opt/node@24/bin/node"; fi
if [ ! -x "$NODE" ]; then NODE=$(command -v node 2>/dev/null || true); fi
if [ -z "$NODE" ] || [ ! -x "$NODE" ]; then
  echo "Node.js is required. Install it with: brew install node" >&2
  exit 1
fi

# host.json is written only after core answers, so a connectable port means a live host.
if [ "$MODE" = autostart ]; then
  PROBE='const fs = require("node:fs"); const net = require("node:net"); let port; try { port = JSON.parse(fs.readFileSync(process.argv[1], "utf8")).webPort } catch { process.exit(1) } if (!Number.isInteger(port) || port < 1 || port > 65535) process.exit(1); const socket = net.connect(port, "127.0.0.1"); socket.setTimeout(800, () => process.exit(1)); socket.on("connect", () => { socket.destroy(); process.exit(0) }); socket.on("error", () => process.exit(1))'
  if [ -f "$HOME/.antumi/host.json" ] && "$NODE" -e "$PROBE" "$HOME/.antumi/host.json"; then
    exit 0
  fi
fi

RUNTIME="$HOME/.antumi/runtime"
VERSION=$(cat "$RUNTIME/current" 2>/dev/null || true)
if [ -z "$VERSION" ]; then
  echo "Antumi runtime is not exported yet. Open the Antumi app first." >&2
  exit 1
fi

HOST="$RUNTIME/versions/$VERSION/backend/host.mjs"
if [ ! -f "$HOST" ]; then
  echo "Antumi runtime $VERSION is incomplete. Reopen the Antumi app to export it again." >&2
  exit 1
fi

ANTUMI_HOME="$HOME/.antumi" exec "$NODE" "$HOST" </dev/null
```

（Task 2 会在 `NODE` 解析后、探活前插入 `install` 分支。）

- [ ] **Step 4: 运行测试，确认通过**

Run: `node node_modules/vitest/vitest.mjs run packages/harmony-pc/src/host/launcher.test.ts`

Expected: 全部 PASS（含原有三条）。

- [ ] **Step 5: 提交**

```bash
git add packages/harmony-pc/scripts/antumi-host.sh packages/harmony-pc/src/host/launcher.test.ts
git commit -m "feat(harmony-pc): start the host quietly from a login entry"
```

（用户未要求提交时跳过本步。）

---

### Task 2: `--install-autostart` 模式

**Files:**
- Modify: `packages/harmony-pc/scripts/antumi-host.sh`
- Test: `packages/harmony-pc/src/host/launcher.test.ts`

**Interfaces:**
- Consumes: Task 1 的参数解析、`HOME` 推导与 `MODE` 变量。
- Produces: `sh antumi-host.sh --install-autostart` 写出三样东西：`~/.config/autostart/`（0755）、`~/.config/antumi-host-autostart`（源脚本逐字副本，0755）、`~/.config/autostart/antumi-host.desktop`（0644，`Exec=/system/bin/sh "<home>/.config/antumi-host-autostart" --autostart`）。每次退出码 0，stdout 只有一行 `Installed login autostart: <entry>`。

- [ ] **Step 1: 写失败的测试**

```ts
it('installs a login entry and a readable copy of the launcher', () => {
  const spaced = mkdtempSync(path.join(tmpdir(), 'antumi autostart-'))
  const result = spawnSync('sh', [launcher, '--install-autostart'], {
    env: { ...process.env, HOME: spaced, ANTUMI_NODE: process.execPath },
    encoding: 'utf8'
  })
  try {
    const copy = path.join(spaced, '.config/antumi-host-autostart')
    const entry = path.join(spaced, '.config/autostart/antumi-host.desktop')
    expect(result.status).toBe(0)
    expect(result.stdout).toContain(`Installed login autostart: ${entry}`)
    expect(result.stdout).not.toContain('token=')
    expect(readFileSync(copy, 'utf8')).toBe(readFileSync(launcher, 'utf8'))
    expect(statSync(copy).mode & 0o777).toBe(0o755)
    const desktop = readFileSync(entry, 'utf8')
    expect(desktop).toContain(`Exec=/system/bin/sh "${copy}" --autostart`)
    expect(desktop).toContain('Terminal=false')
    expect(statSync(entry).mode & 0o777).toBe(0o644)
    expect(statSync(path.dirname(entry)).mode & 0o777).toBe(0o755)
  } finally {
    rmSync(spaced, { recursive: true, force: true })
  }
})

it('installs idempotently', () => {
  expect(run(['--install-autostart']).status).toBe(0)
  const entry = path.join(home, '.config/autostart/antumi-host.desktop')
  const first = readFileSync(entry, 'utf8')
  expect(run(['--install-autostart']).status).toBe(0)
  expect(readFileSync(entry, 'utf8')).toBe(first)
})
```

顶部导入 `statSync`。

- [ ] **Step 2: 运行测试，确认失败**

Run: `node node_modules/vitest/vitest.mjs run packages/harmony-pc/src/host/launcher.test.ts`

Expected: 两条新用例失败——安装模式被忽略，脚本因 runtime 未导出退出 1。

- [ ] **Step 3: 实现 install 分支**

在 `NODE` 解析之后、探活之前插入：

```sh
if [ "$MODE" = install ]; then
  CONFIG="$HOME/.config"
  COPY="$CONFIG/antumi-host-autostart"
  ENTRY="$CONFIG/autostart/antumi-host.desktop"
  mkdir -p "$CONFIG/autostart"
  chmod 0755 "$CONFIG/autostart"

  # The exported launcher is 0660, unreadable to the desktop; the login entry uses this copy.
  HERE=$(cd "$(dirname "$0")" && pwd)
  if [ "$HERE/$(basename "$0")" != "$COPY" ] && ! cmp -s "$0" "$COPY" 2>/dev/null; then
    cp "$0" "$COPY"
  fi
  chmod 0755 "$COPY"

  TMP="$CONFIG/autostart/.antumi-host.desktop.$$"
  printf '%s\n' \
    '[Desktop Entry]' \
    'Type=Application' \
    'Name=Antumi Host' \
    'Comment=Starts the Antumi host in the background' \
    "Exec=/system/bin/sh \"$COPY\" --autostart" \
    'Terminal=false' \
    'NoDisplay=true' \
    'X-GNOME-Autostart-enabled=true' > "$TMP"
  if cmp -s "$TMP" "$ENTRY" 2>/dev/null; then rm -f "$TMP"; else mv "$TMP" "$ENTRY"; fi
  chmod 0644 "$ENTRY"
  echo "Installed login autostart: $ENTRY"
  exit 0
fi
```

- [ ] **Step 4: 运行测试，确认通过**

Run: `node node_modules/vitest/vitest.mjs run packages/harmony-pc/src/host/launcher.test.ts`

Expected: 全部 PASS。

- [ ] **Step 5: 提交**

```bash
git add packages/harmony-pc/scripts/antumi-host.sh packages/harmony-pc/src/host/launcher.test.ts
git commit -m "feat(harmony-pc): install a login entry for the host"
```

（用户未要求提交时跳过本步。）

---

### Task 3: 应用提示与文档

**Files:**
- Modify: `packages/harmony-pc/entry/src/main/ets/pages/Index.ets`
- Modify: `packages/harmony-pc/README.md`
- Modify: `packages/harmony-pc/VERIFY.md`

**Interfaces:**
- Consumes: `--install-autostart` 的调用方式（Task 2）；`Index.ets` 现有的 `LAUNCHER_COMMAND` 常量与两处提示 UI。

- [ ] **Step 1: 在 `Index.ets` 加常量与提示**

在 `const LAUNCHER_COMMAND = 'sh ~/.antumi/bin/antumi-host';` 后加：

```ts
const AUTOSTART_COMMAND = 'sh ~/.antumi/bin/antumi-host --install-autostart';
```

在 `hostLost` 分支的 `if (this.copied !== '') { ... }` 之后、以及 `Stage.Waiting` 分支同样的 `if` 之后，各加：

```ts
Text('希望登录后自动启动，在终端运行一次：')
  .fontSize(12)
Text(AUTOSTART_COMMAND)
  .fontSize(13)
  .copyOption(CopyOptions.LocalDevice)
```

- [ ] **Step 2: 更新 `README.md`**

「第一次运行」加一步（其后步骤顺延）：允许应用导出运行时时，在终端运行一次

```sh
sh ~/.antumi/bin/antumi-host --install-autostart
```

此后登录桌面时宿主自动在后台启动；只想立刻用手动方式启动，仍可运行 `sh ~/.antumi/bin/antumi-host`。

「保持运行」替换「登录自启尚未实现……」为：登录自启由 `~/.config/autostart/antumi-host.desktop` 与 `~/.config/antumi-host-autostart` 副本实现；副本只在启动器逻辑变化后需要重新运行一次 `--install-autostart`。手动启动仍是前台进程，保持终端打开。

「故障排查」加一行：应用显示「宿主已断开」而登录后没有自动恢复 → 检查上述两个文件是否存在，必要时重跑 `--install-autostart`，再手动运行启动命令。

- [ ] **Step 3: 更新 `VERIFY.md`**

在 V2 之后加「## V6：登录自启」：运行一次 `--install-autostart`，`ls -l ~/.config/antumi-host-autostart ~/.config/autostart/antumi-host.desktop` 应为 `0755`/`0644`；重启后**不打开终端**直接打开应用应能载入看板；用 `ps -o uid,args` 记录宿主进程属主与 `~/.antumi/host.json` 修改时间。停止条件：重启后应用连不上且条目未被任何 uid 执行 → 记录条目是否被读取、以何 uid 执行，不再反复试探权限，转用登录 shell 启动钩子（方案 C）+ `Terminal=true` 启动项（方案 B'）。

- [ ] **Step 4: 验证文档与测试**

Run: `node node_modules/vitest/vitest.mjs run packages/harmony-pc`

Expected: 全部 PASS（文档与 ArkTS 文案不参与单测；无 pnpm 时不跑 typecheck）。

- [ ] **Step 5: 提交**

```bash
git add packages/harmony-pc/entry/src/main/ets/pages/Index.ets \
  packages/harmony-pc/README.md packages/harmony-pc/VERIFY.md
git commit -m "docs(harmony-pc): document host login autostart"
```

（用户未要求提交时跳过本步。）

---

### Task 4: 设备验证与 CHANGELOG（与用户一起）

**Files:**
- Modify: `CHANGELOG.md`（仅验证通过后）

**Interfaces:**
- Consumes: Task 1–3 的全部改动。

- [ ] **Step 1: 构建并安装 HAP**

```sh
node packages/harmony-pc/scripts/package.mjs
cd packages/harmony-pc
NODE_HOME=/data/service/hnp/hmos-clt.org/hmos-clt_1.0.0/node/bin \
DEVECO_SDK_HOME=/data/service/hnp/hmos-clt.org/hmos-clt_1.0.0/sdk \
/data/service/hnp/hmos-clt.org/hmos-clt_1.0.0/hvigor/bin/hvigorw assembleHap \
  --mode module -p product=default -p module=entry@default -p buildMode=debug --no-daemon
hdc install -r entry/build/default/outputs/default/entry-default-signed.hap
```

`package.mjs` 会把新启动器写进 rawfile 与 `~/.antumi/bin/antumi-host`。

- [ ] **Step 2: 打开应用导出运行时，安装登录条目**

打开应用直到显示「运行时已导出」，然后在终端：

```sh
sh ~/.antumi/bin/antumi-host --install-autostart
ls -l ~/.config/antumi-host-autostart ~/.config/autostart/antumi-host.desktop
```

Expected: 副本 `0755`、`.desktop` `0644`。

- [ ] **Step 3: 请用户重启并验证**

重启后不打开终端，直接打开 Antumi。记录：能否载入看板；`ps -o uid,args` 中宿主/node 的属主；`ls -l ~/.antumi/host.json` 的修改时间。

- [ ] **Step 4: 通过则写 CHANGELOG**

在 `CHANGELOG.md` 的 `## 未发布` → `### 改进` 下加一行：

```md
- 鸿蒙 PC：登录桌面后宿主自动在后台启动，打开应用即可用，不再需要先开终端运行命令。
```

不通过则不写，把结论按 Stop 条件记入 `packages/harmony-pc/VERIFY.md` 的 V6 并转方案 C + B'。

- [ ] **Step 5: 提交**

```bash
git add CHANGELOG.md packages/harmony-pc/VERIFY.md
git commit -m "docs: record the verified host login autostart"
```

（用户未要求提交时跳过本步。）
