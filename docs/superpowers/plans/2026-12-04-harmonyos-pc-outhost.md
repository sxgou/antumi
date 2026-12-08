# HarmonyOS PC Out-of-Sandbox Host Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the HarmonyOS PC app a pure ArkWeb client of a host the user starts in a terminal, so agents, PTYs and git run as user processes outside the HAP sandbox.

**Architecture:** The HAP exports its bundled runtime (`web/` + `backend/`) to `~/.antumi/runtime/versions/<version>/`, keeps `runtime/current` pointing at it, and installs a POSIX `sh` launcher at `~/.antumi/bin/antumi-host`. The user runs that launcher; `host.mjs` starts the static server, core and daemon, then writes `~/.antumi/host.json` (`webPort` + core endpoint). The app reads that file, loads the renderer over loopback, and reconnects by re-reading the file; the app never starts or supervises a process.

**Tech Stack:** TypeScript host (`packages/harmony-pc/src/host`, vitest), ArkTS/ArkUI shell (API 26, 2in1), ArkWeb, POSIX `sh` launcher, hvigor + hdc for device builds.

**Spec:** `docs/superpowers/specs/2026-12-04-harmonyos-pc-outhost-design.md`

## Global Constraints

- Host, core and daemon bind `127.0.0.1` only. The only secret is the core token from `host.json`; never print, document or commit its value. UI and docs show only the command and paths.
- `~/.antumi/host.json` is mode `0644` (the app is a different uid), written to a temp name and renamed. Runtime directories are `0755`, files `0644`. The app runs as uid `20020298`; the user's home and `~/.antumi` are uid `20001006`.
- Runtime version is the repo root `package.json` version (`0.22.4` at plan time), written to rawfile `runtime-version`. The HAP `versionName` stays `0.0.0-m0`; it is display-only and must not select runtime directories.
- Layout is fixed: `~/.antumi/runtime/current`, `~/.antumi/runtime/versions/<version>/{.version,web,backend}`, `~/.antumi/bin/antumi-host`, `~/.antumi/host.json`.
- The host must run with no environment variables: `ANTUMI_HOME` defaults to `~/.antumi`; `webRoot`, `backendDir` and the version derive from the module's own location; the previous `host.json.webPort` is the preferred port.
- The app may not exec anything, directly, through `sh`, through a native child process, or by copying a binary into the sandbox. Remove all such code; keep `EXEC-POLICY.md` and `M0.md` as historical records.
- The launcher is invoked as `sh ~/.antumi/bin/antumi-host`; it must not depend on an exec bit. It contains no token or password.
- Permissions: keep `INTERNET` and `ACCESS_USER_FULL_DISK`; remove `KEEP_BACKGROUND_RUNNING` and `backgroundModes`.
- Cross-uid sharing is a hard gate: if the host cannot read the exported `.js` files, or the app cannot read the host-written `host.json`, stop and report — do not work around it with exec.
- Verify host TypeScript with `pnpm typecheck && pnpm test`. Verify ArkTS/native changes with the hvigor build. No `signingConfigs` and no signing material in the repo.
- UI copy is Chinese, matching the existing app. Colours come from `$r(...)` resources and `styles.css` tokens, never hard-coded.
- One commit per task, with the exact message given. Commit locally only; do not push.

## Review Focus

The five failure modes most likely to bite a person using this software, most likely first. Each is pinned to a check in the task that owns the code.

1. **Two uids sharing `~/.antumi`** — the app exports the runtime and reads `host.json`; the host reads the runtime and writes `host.json`. Expected: both directions succeed with `0755`/`0644`. Pinned to the Task 5 V0 checklist (device).
2. **No host, or `host.json` absent/half-written/malformed at launch** — expected: a waiting page with the command and an automatic retry, never a crash. Pinned to Task 6 manual check 3 and to `readHostFile` returning null in Task 2's tests.
3. **Host restarted with a new core port/token while the page is open** — expected: the renderer reconnects within about a second without an app restart. Pinned to Task 6 manual check 5; the live-read bridge is what makes it work.
4. **Host restarted with the same webPort, then with a different one** — expected: no ArkWeb reload when the port is unchanged; exactly one reload when it changes. Pinned to Task 6 manual checks 5 and 6.
5. **Interrupted export, or `current` pointing at a version whose `backend/host.mjs` is missing** — expected: the launcher prints the incomplete-runtime message and exits 1; the next app launch re-exports. Pinned to Task 3 launcher tests and Task 4's marker rules.

---

### Task 1: Resolve host options without environment variables

**Files:**
- Create: `packages/harmony-pc/src/host/host-options.ts`
- Create: `packages/harmony-pc/src/host/host-options.test.ts`
- Modify: `packages/harmony-pc/src/host/host-main.ts`

**Interfaces:**
- Consumes: `HostOptions` from `./start-host`; `readHostFile(home?: string)` from `./host-file`; `antumiHome(env?, homedir?)` from `@antumi/protocol/node`.
- Produces: `resolveHostOptions(env: NodeJS.ProcessEnv, backendDir: string, home?: string): Promise<HostOptions>`.

- [ ] **Step 1: Write the failing tests**

```ts
// packages/harmony-pc/src/host/host-options.test.ts
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { writeHostFile } from './host-file'
import { resolveHostOptions } from './host-options'

let root: string
let backendDir: string
let home: string

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'antumi-options-'))
  backendDir = path.join(root, 'backend')
  mkdirSync(backendDir)
  mkdirSync(path.join(root, 'web'))
  writeFileSync(path.join(root, '.version'), '0.22.4\n')
  home = path.join(root, 'user')
  mkdirSync(home)
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('resolveHostOptions', () => {
  it('derives version, web root and backend dir from the bundle', async () => {
    const options = await resolveHostOptions({}, backendDir, home)
    expect(options).toEqual({
      version: '0.22.4',
      home: path.join(home, '.antumi'),
      webRoot: path.join(root, 'web'),
      backendDir,
      preferredWebPort: undefined
    })
  })

  it('honors ANTUMI_HOME', async () => {
    const custom = path.join(root, 'custom')
    const options = await resolveHostOptions({ ANTUMI_HOME: custom }, backendDir, home)
    expect(options.home).toBe(path.resolve(custom))
  })

  it('rejects a missing or empty version file', async () => {
    rmSync(path.join(root, '.version'))
    await expect(resolveHostOptions({}, backendDir, home)).rejects.toThrow(/\.version is missing or empty/)
    writeFileSync(path.join(root, '.version'), '  \n')
    await expect(resolveHostOptions({}, backendDir, home)).rejects.toThrow(/\.version is missing or empty/)
  })

  it('prefers ANTUMI_WEB_PORT over the recorded port', async () => {
    await writeHostFile({ webPort: 4321, core: { port: 5678, token: 't', pid: 1, protocolVersion: 1 } }, path.join(home, '.antumi'))
    const options = await resolveHostOptions({ ANTUMI_WEB_PORT: '5555' }, backendDir, home)
    expect(options.preferredWebPort).toBe(5555)
  })

  it('reuses the recorded port when ANTUMI_WEB_PORT is absent or invalid', async () => {
    await writeHostFile({ webPort: 4321, core: { port: 5678, token: 't', pid: 1, protocolVersion: 1 } }, path.join(home, '.antumi'))
    expect((await resolveHostOptions({}, backendDir, home)).preferredWebPort).toBe(4321)
    expect((await resolveHostOptions({ ANTUMI_WEB_PORT: 'nope' }, backendDir, home)).preferredWebPort).toBe(4321)
  })
})
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm exec vitest run packages/harmony-pc/src/host/host-options.test.ts`
Expected: FAIL — cannot resolve `./host-options`.

- [ ] **Step 3: Implement `resolveHostOptions`**

```ts
// packages/harmony-pc/src/host/host-options.ts
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { antumiHome } from '@antumi/protocol/node'
import { readHostFile } from './host-file'
import type { HostOptions } from './start-host'

const VERSION_FILE = '.version'

function port(value: string | undefined): number | undefined {
  if (value === undefined) return undefined
  const parsed = Number(value)
  return Number.isInteger(parsed) && parsed > 0 && parsed <= 65535 ? parsed : undefined
}

export async function resolveHostOptions(
  env: NodeJS.ProcessEnv,
  backendDir: string,
  home: string = homedir()
): Promise<HostOptions> {
  const versionFile = path.join(backendDir, '..', VERSION_FILE)
  let version = ''
  try {
    version = (await readFile(versionFile, 'utf8')).trim()
  } catch {
    // Reported below with the path, which is more useful than a bare ENOENT.
  }
  if (version === '') throw new Error(`${versionFile} is missing or empty`)
  const antumi = antumiHome(env, home)
  return {
    version,
    home: antumi,
    webRoot: path.join(backendDir, '..', 'web'),
    backendDir,
    preferredWebPort: port(env.ANTUMI_WEB_PORT) ?? (await readHostFile(antumi))?.webPort
  }
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `pnpm exec vitest run packages/harmony-pc/src/host/host-options.test.ts`
Expected: PASS (5 tests).

- [ ] **Step 5: Rewrite `host-main.ts` to derive its own options**

```ts
// packages/harmony-pc/src/host/host-main.ts
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { resolveHostOptions } from './host-options'
import { startHost } from './start-host'

async function main(): Promise<void> {
  const backendDir = path.dirname(fileURLToPath(import.meta.url))
  const options = await resolveHostOptions(process.env, backendDir)
  const host = await startHost(options)
  console.info(`[antumi] host listening at ${host.url}`)
  const shutdown = (): void => {
    void host.close().finally(() => process.exit(0))
  }
  process.once('SIGTERM', shutdown)
  process.once('SIGINT', shutdown)
}

const entry = process.argv[1]
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  main().catch((error) => {
    console.error(`[antumi] host failed: ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  })
}
```

The URL printed here carries the token. It is printed to the terminal where the user started the host (the same trust boundary as `host.json`); do not paste it into docs, tests or the plan.

- [ ] **Step 6: Typecheck and rerun the host tests**

Run: `pnpm typecheck && pnpm exec vitest run packages/harmony-pc/src/host`
Expected: typecheck clean; all host tests PASS.

- [ ] **Step 7: Commit**

```bash
git add packages/harmony-pc/src/host/host-options.ts packages/harmony-pc/src/host/host-options.test.ts packages/harmony-pc/src/host/host-main.ts
git commit -m "feat(harmony-pc): run the host without environment variables" -m "The launcher runs host.mjs with no environment of its own, so the host now derives its version and directories from the bundle it was started from. It reuses the recorded web port so the renderer keeps its origin."
```

---

### Task 2: Let the app read the host handshake

**Files:**
- Modify: `packages/harmony-pc/src/host/host-file.ts`
- Modify: `packages/harmony-pc/src/host/host-file.test.ts`

**Interfaces:**
- Produces: `writeHostFile(file: HostFile, home?: string)` leaves `host.json` mode `0644` and creates `~/.antumi` with `0755` when absent.

- [ ] **Step 1: Update the test to require a cross-user readable handshake**

Replace the owner-only test and update `tempRoot()`'s probe to `0644`:

```ts
// Some filesystems (OpenHarmony's home among them) grant the group access whatever mode is asked,
// so prefer a temp root that honors the modes the host file needs.
function tempRoot(): string {
  for (const candidate of [tmpdir(), '/tmp']) {
    if (!existsSync(candidate)) continue
    let probe: string | undefined
    try {
      probe = mkdtempSync(path.join(candidate, 'antumi-mode-'))
      writeFileSync(path.join(probe, 'probe'), '', { mode: 0o644 })
      if ((statSync(path.join(probe, 'probe')).mode & 0o777) === 0o644) return candidate
    } catch {
      // Not usable; try the next root.
    } finally {
      if (probe !== undefined) rmSync(probe, { recursive: true, force: true })
    }
  }
  return tmpdir()
}

// ...

  it('writes a cross-user readable handshake and leaves no temp file behind', async () => {
    const home = tempHome()
    await writeHostFile(file, home)
    if (process.platform !== 'win32') {
      expect(statSync(path.join(home, 'host.json')).mode & 0o777).toBe(0o644)
    }
    expect(readdirSync(home).filter((name) => name.endsWith('.tmp'))).toEqual([])
  })
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `pnpm exec vitest run packages/harmony-pc/src/host/host-file.test.ts`
Expected: FAIL — mode is `0600`, not `0644`.

- [ ] **Step 3: Write the file `0644` explicitly**

In `host-file.ts`, import `chmod`, create the directory with `0o755`, and chmod after writing:

```ts
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises'

// ...
  // The app is a different uid and must reach host.json; a new directory is traversable, while an
  // existing one keeps whatever mode the user already had.
  await mkdir(dir, { recursive: true, mode: 0o755 })
  const target = path.join(dir, 'host.json')
  const tmp = `${target}.${randomBytes(4).toString('hex')}.tmp`
  await writeFile(tmp, JSON.stringify(file), { mode: 0o644 })
  // umask can narrow the mode writeFile asks for; the app must be able to read the handshake.
  await chmod(tmp, 0o644)
  await rename(tmp, target)
```

- [ ] **Step 4: Run the host tests to verify they pass**

Run: `pnpm exec vitest run packages/harmony-pc/src/host/host-file.test.ts packages/harmony-pc/src/host/start-host.test.ts packages/harmony-pc/src/host/host-options.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/harmony-pc/src/host/host-file.ts packages/harmony-pc/src/host/host-file.test.ts
git commit -m "fix(harmony-pc): let the app read the host handshake" -m "The app runs as a different uid from the host, so an owner-only file is not readable. host.json is now written 0644 through a temp file and rename, and a newly created ~/.antumi is traversable."
```

---

### Task 3: Ship the runtime version and launcher in the HAP

**Files:**
- Create: `packages/harmony-pc/scripts/antumi-host.sh`
- Create: `packages/harmony-pc/src/host/launcher.test.ts`
- Modify: `packages/harmony-pc/scripts/package.mjs`

**Interfaces:**
- Produces: launcher source at `packages/harmony-pc/scripts/antumi-host.sh`; packaging writes rawfile `antumi-host` and rawfile `runtime-version` (`<root package.json version>\n`). The launcher expects `$HOME/.antumi/runtime/current` and `versions/<version>/backend/host.mjs`.

- [ ] **Step 1: Write the launcher**

```sh
#!/bin/sh
# Starts the Antumi host as a user process. Keep this terminal open, or run it in a background tab.
set -eu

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

NODE="${ANTUMI_NODE:-}"
if [ -z "$NODE" ]; then NODE="${HOMEBREW_PREFIX:-$HOME/.harmonybrew}/bin/node"; fi
if [ ! -x "$NODE" ]; then NODE="${HOMEBREW_PREFIX:-$HOME/.harmonybrew}/opt/node@24/bin/node"; fi
if [ ! -x "$NODE" ]; then NODE=$(command -v node 2>/dev/null || true); fi
if [ -z "$NODE" ] || [ ! -x "$NODE" ]; then
  echo "Node.js is required. Install it with: brew install node" >&2
  exit 1
fi

ANTUMI_HOME="$HOME/.antumi" exec "$NODE" "$HOST"
```

- [ ] **Step 2: Write the failing launcher tests**

```ts
// packages/harmony-pc/src/host/launcher.test.ts
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const launcher = fileURLToPath(new URL('../../scripts/antumi-host.sh', import.meta.url))

describe.runIf(process.platform !== 'win32')('antumi-host launcher', () => {
  let home: string

  beforeEach(() => {
    home = mkdtempSync(path.join(tmpdir(), 'antumi-launcher-'))
  })

  afterEach(() => {
    rmSync(home, { recursive: true, force: true })
  })

  function run(): ReturnType<typeof spawnSync> {
    return spawnSync('sh', [launcher], {
      env: { ...process.env, HOME: home, ANTUMI_NODE: process.execPath },
      encoding: 'utf8'
    })
  }

  it('explains that the runtime must be exported first', () => {
    const result = run()
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('Open the Antumi app')
  })

  it('refuses a version whose host is missing', () => {
    mkdirSync(path.join(home, '.antumi/runtime/versions/0.22.4'), { recursive: true })
    writeFileSync(path.join(home, '.antumi/runtime/current'), '0.22.4\n')
    const result = run()
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('incomplete')
  })

  it('runs the host from the current version with ANTUMI_HOME set', () => {
    const version = path.join(home, '.antumi/runtime/versions/0.22.4')
    mkdirSync(path.join(version, 'backend'), { recursive: true })
    writeFileSync(path.join(home, '.antumi/runtime/current'), '0.22.4\n')
    writeFileSync(path.join(version, 'backend/host.mjs'), "console.log(`host-ran ${process.env.ANTUMI_HOME}`)\n")
    const result = run()
    expect(result.status).toBe(0)
    expect(result.stdout).toContain(`host-ran ${path.join(home, '.antumi')}`)
  })
})
```

- [ ] **Step 3: Run the tests to verify they fail**

Run: `pnpm exec vitest run packages/harmony-pc/src/host/launcher.test.ts`
Expected: FAIL — launcher file not found.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `pnpm exec vitest run packages/harmony-pc/src/host/launcher.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Extend packaging with the version and launcher**

In `package.mjs`, add `readFileSync` and `writeFileSync` to the `node:fs` import. After the loop that copies `web`/`backend` into `rawfile` and before `report('rawfile', rawfile)`, add:

```js
// The HAP's versionName is display-only; the runtime version is the repo package version.
const version = JSON.parse(readFileSync(path.join(repo, 'package.json'), 'utf8')).version
writeFileSync(path.join(rawfile, 'runtime-version'), `${version}\n`)
cpSync(path.join(pkg, 'scripts/antumi-host.sh'), path.join(rawfile, 'antumi-host'))
```

- [ ] **Step 6: Check the script parses**

Run: `node --check packages/harmony-pc/scripts/package.mjs`
Expected: exit 0, no output.

- [ ] **Step 7: Commit**

```bash
git add packages/harmony-pc/scripts/antumi-host.sh packages/harmony-pc/src/host/launcher.test.ts packages/harmony-pc/scripts/package.mjs
git commit -m "build(harmony-pc): ship the runtime version and launcher in the HAP" -m "The app needs a version to name its runtime directory and a launcher to hand the user, neither of which the HAP versionName provides. Packaging now writes both into rawfile beside web and backend."
```

---

### Task 4: Export a versioned runtime outside the sandbox

**Files:**
- Create: `packages/harmony-pc/entry/src/main/ets/shell/Home.ets`
- Modify: `packages/harmony-pc/entry/src/main/ets/host/RuntimeBundle.ets`
- Modify: `packages/harmony-pc/entry/src/main/ets/pages/Index.ets`

**Interfaces:**
- Consumes: rawfile `runtime-version`, `antumi-host`, `web/`, `backend/` (Task 3).
- Produces:
  - `runtimeVersion(context: common.Context): string` — the trimmed rawfile version; throws when empty.
  - `ensure(context: common.Context, home: string, version: string): Promise<string>` — returns the version directory containing `web/` and `backend/`, installing the launcher on the way.
  - `userHome(): string` from `shell/Home.ets`.

- [ ] **Step 1: Create `Home.ets`**

```ts
// packages/harmony-pc/entry/src/main/ets/shell/Home.ets
import { process } from '@kit.ArkTS';

const PROCESS = new process.ProcessManager();

// The app sandbox has no other way to name the user's real home, where the host and runtime live.
export function userHome(): string {
  try {
    const home = PROCESS.getEnvironmentVar('HOME');
    return home ? home : '';
  } catch (error) {
    console.error(`[antumi] read HOME failed: ${JSON.stringify(error)}`);
    return '';
  }
}
```

- [ ] **Step 2: Rewrite `RuntimeBundle.ets` for the external layout**

Keep the existing `exists`, `writeFile` and `extract` helpers. Add `import { util } from '@kit.ArkTS'` and `import fileIO from '@ohos.fileio'`, and replace the module's constants and `ensure` with:

```ts
const VERSION_FILE = '.version';
const VERSION_RAWFILE = 'runtime-version';
const LAUNCHER_RAWFILE = 'antumi-host';

export function runtimeVersion(context: common.Context): string {
  const bytes = context.resourceManager.getRawFileContentSync(VERSION_RAWFILE);
  const version = util.TextDecoder.create('utf-8').decodeToString(bytes).trim();
  if (version === '') throw new Error(`rawfile ${VERSION_RAWFILE} is empty`);
  return version;
}
```

`ensure(context, home, version)` must do, in order. Add a `writeText(path, text)` helper beside `writeFile`: open with `CREATE | WRITE_ONLY | TRUNC` and call `fs.writeSync(file.fd, text)` (the OHOS write accepts a string); read text with `fs.readTextSync`.

1. Throw `HOME is not set` when `home === ''`.
2. Compute `antumi = `${home}/.antumi``, `runtimeDir = `${antumi}/runtime``, `versionsDir = `${runtimeDir}/versions``, `versionDir = `${versionsDir}/${version}``, `staging = `${versionsDir}/.staging-${version}``.
3. Install the launcher: `mkdirSync(`${antumi}/bin`, true)`, write rawfile `antumi-host` with `writeFile`, then best-effort `fileIO.chmodSync(path, 0o755)` in a try/catch.
4. If `versionDir` is complete (`.version` reads exactly `version`, and `web` and `backend` both exist), return `versionDir` without touching anything.
5. `await sleep(0)`; remove `staging` if present (`fs.rmdirSync`); `fs.mkdirSync(staging, true)`; `extract(context, 'web', `${staging}/web`)`; `extract(context, 'backend', `${staging}/backend`)`; write `staging/.version` with `version` last.
6. Remove an existing incomplete `versionDir`, then `fs.renameSync(staging, versionDir)`.
7. Best-effort recursive mode fix on `versionDir`: directories `0o755`, files `0o644`, each `fileIO.chmodSync` in its own try/catch (T3 showed chmod can be a no-op on some paths; V0 verifies the result).
8. Read the old `runtimeDir/current` (missing → `''`). Write `runtimeDir/current.tmp` with `version`, then `fs.renameSync` it to `current` (atomic commit; the old value is the previous version to keep).
9. Prune `versionsDir`: keep `version`, the old `current` value, and any `.staging-*`; `fs.rmdirSync` the rest inside a try/catch (a running host's directory may be busy; the next launch retries).
10. Return `versionDir`.

- [ ] **Step 3: Reduce `Index.ets` to export + waiting**

Replace the page with stages `Setup | Working | Waiting | Failed`; remove every M0 probe (`probeFile`, `probePick`, `probeGit`, `probeLogin`, `probePreview`), the `diag*`/`diagnoseHome` helpers, the `Web` block, and the imports of `spawnDetached`, `BrewProbe`, `HostProcess`, `ShellBridge`, `PreviewScheme`, `Folders`.

State: `stage`, `fullDisk`, `error`, `version`, `runtimeDir`, `hostSummary`, `copied`. Methods:

```ts
private async bootstrap(): Promise<void> {
  this.stage = Stage.Working;
  let step = '读取运行时版本';
  try {
    const version = runtimeVersion(this.context());
    this.version = version;
    step = '导出运行时';
    this.runtimeDir = await ensure(this.context(), userHome(), version);
    this.hostSummary = summarizeHost(`${userHome()}/.antumi/host.json`);
    this.stage = Stage.Waiting;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[antumi] bootstrap failed at ${step}: ${message}`);
    this.error = `${step}失败：${message}`;
    this.stage = Stage.Failed;
  }
}
```

`summarizeHost(path)` reads the file with `fs.accessSync`/`fs.readTextSync`, extracts only the page port with `/"webPort"\s*:\s*(\d+)/`, and returns `尚未启动宿主` (absent/unreadable), `host.json 无法解析` (no match), or `宿主已运行（页面端口 <n>）`. It never reads or shows the token.

The Waiting view shows `运行时 ${version} 已导出`, the version dir, `在终端运行：`, `sh ~/.antumi/bin/antumi-host` (with `.copyOption(CopyOptions.LocalDevice)`), a `复制命令` button using `pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, ...)` / `getSystemPasteboard().setData(...)` (failure sets `copied = '复制失败，请手动选择'`), `this.hostSummary`, a `重新检测` button that recomputes `hostSummary`, and `日志：~/.antumi/logs/`. Keep the `SetupPage` branch and a Failed branch showing `this.error`. The full ArkWeb page returns in Task 6.

- [ ] **Step 4: Build the HAP**

```sh
cd packages/harmony-pc
NODE_HOME=/data/service/hnp/hmos-clt.org/hmos-clt_1.0.0/node/bin \
DEVECO_SDK_HOME=/data/service/hnp/hmos-clt.org/hmos-clt_1.0.0/sdk \
/data/service/hnp/hmos-clt.org/hmos-clt_1.0.0/hvigor/bin/hvigorw assembleHap \
  --mode module -p product=default -p module=entry@default -p buildMode=debug --no-daemon
```

Expected: `BUILD SUCCESSFUL`. The rawfile entries from Task 3 are not required to compile; they arrive in Task 5's packaging run.

- [ ] **Step 5: Commit**

```bash
git add packages/harmony-pc/entry/src/main/ets/shell/Home.ets packages/harmony-pc/entry/src/main/ets/host/RuntimeBundle.ets packages/harmony-pc/entry/src/main/ets/pages/Index.ets
git commit -m "feat(harmony-pc): export a versioned runtime outside the sandbox" -m "The host runs in a different process and uid, so the app's sandbox is unreachable. The app now exports web and backend into ~/.antumi/runtime/versions/<version>, commits runtime/current by rename, keeps the new and previous versions, and installs the launcher."
```

---

### Task 5: Prove the cross-uid gate on the device (V0)

**Files:**
- Create: `packages/harmony-pc/V0.md`

**Interfaces:**
- Consumes: Tasks 1–4.
- Produces: a written V0 record. This is a stop gate: if either direction fails, stop the plan and report; do not continue to Task 6.

- [ ] **Step 1: Package, build and install**

```sh
cd /storage/Users/currentUser/Documents/Programs/antumi
PATH=/data/service/hnp/hmos-clt.org/hmos-clt_1.0.0/node/bin:$PATH node packages/harmony-pc/scripts/package.mjs
ls packages/harmony-pc/entry/src/main/resources/rawfile
cd packages/harmony-pc
NODE_HOME=/data/service/hnp/hmos-clt.org/hmos-clt_1.0.0/node/bin \
DEVECO_SDK_HOME=/data/service/hnp/hmos-clt.org/hmos-clt_1.0.0/sdk \
/data/service/hnp/hmos-clt.org/hmos-clt_1.0.0/hvigor/bin/hvigorw assembleHap \
  --mode module -p product=default -p module=entry@default -p buildMode=debug --no-daemon
hdc -t 127.0.0.1:35161 install -r entry/build/default/outputs/default/entry-default-signed.hap
hdc -t 127.0.0.1:35161 shell aa start -a EntryAbility -b app.antumi.pc
```

Expected: rawfile lists `antumi-host`, `runtime-version`, `web`, `backend`; install succeeds; the app opens.

- [ ] **Step 2: Let the app export**

Grant full-disk access when prompted and wait for the Waiting page. Record the version and directory it shows. Expected: `~/.antumi/runtime/versions/<version>/{.version,web,backend}` and `~/.antumi/bin/antumi-host` exist.

- [ ] **Step 3: Verify the forward direction from the user terminal**

```sh
id
ls -l ~/.antumi ~/.antumi/runtime ~/.antumi/runtime/versions
cat ~/.antumi/runtime/current
ls -l ~/.antumi/runtime/versions/<version> ~/.antumi/runtime/versions/<version>/backend/host.mjs
head -c 200 ~/.antumi/runtime/versions/<version>/backend/host.mjs
ls -l ~/.antumi/bin/antumi-host
sh ~/.antumi/bin/antumi-host
```

Expected: `current` matches the app's version; modes are `0755`/`0644` (or state exactly what they are); `head` shows the host bundle; the launcher starts the host and prints `[antumi] host listening at ...`. Record the actual owner and modes. This proves the host (user uid) can read what the app wrote.

- [ ] **Step 4: Verify the host handshake and the reverse direction**

While the host runs, verify without copying the token:

```sh
# Prints only the shape: webPort present, core.port present, token present (value not printed).
grep -o '"webPort":[0-9]*\|"port":[0-9]*\|"token":"[^"]*"' ~/.antumi/host.json | sed 's/"token":".*"/"token":"<redacted>"/'
curl -s -o /dev/null -w '%{http_code}\n' "http://127.0.0.1:<webPort>/"
```

Expected: HTTP `200`. Stop the host with Ctrl+C, then relaunch the app from the desktop. Expected: the Waiting page shows `宿主已运行（页面端口 <n>）`, proving the app (its uid) read the host-written `host.json`.

- [ ] **Step 5: Record V0 and stop if needed**

Write `packages/harmony-pc/V0.md` with: date and device, `id` output, the three uids, each command above and its result, the actual modes, and one line for each direction — “app → host: pass/fail (evidence)” and “host → app: pass/fail (evidence)”. No token value. Include the exact failure text if a direction fails. If either direction fails, stop here and report; Task 6 depends on both passing.

- [ ] **Step 6: Commit**

```bash
git add packages/harmony-pc/V0.md
git commit -m "docs(harmony-pc): record the V0 cross-uid check"
```

---

### Task 6: Connect to a host the user started

**Files:**
- Create: `packages/harmony-pc/entry/src/main/ets/host/HostClient.ets`
- Modify: `packages/harmony-pc/entry/src/main/ets/shell/ShellBridge.ets`
- Modify: `packages/harmony-pc/entry/src/main/ets/pages/Index.ets`
- Modify: `packages/harmony-pc/entry/src/main/ets/entryability/EntryAbility.ets`
- Modify: `packages/harmony-pc/entry/src/main/module.json5`
- Delete: `packages/harmony-pc/entry/src/main/ets/host/HostProcess.ets`
- Delete: `packages/harmony-pc/entry/src/main/ets/host/Background.ets`

**Interfaces:**
- Produces:
  - `interface CoreEndpoint { port: number; token: string; pid?: number; protocolVersion?: number; version?: string }`
  - `interface HostFile { webPort: number; core: CoreEndpoint }`
  - `readHostFile(home: string): HostFile | null`
  - `coreEndpoint(home: string): CoreEndpoint | null` — synchronous, reads the file on every call, never cached, no TCP probe.
  - `reachable(port: number): Promise<boolean>`
  - `waitForHost(home: string, timeoutMs: number): Promise<HostFile | null>`

- [ ] **Step 1: Create `HostClient.ets`**

Copy `reachable` verbatim from `HostProcess.ets:79-94` (with `socket` from `@kit.NetworkKit`), and add a local `sleep`. Read the file with `fileIo as fs` from `@kit.CoreFileKit`. `readHostFile` keeps the existing shape check; `JSON.parse` needs one assertion because ArkTS types it as `Object` — keep the assertion local to this function. `coreEndpoint` is the only synchronous method:

```ts
// The renderer retries once a second, and a restarted host writes a new port and token into this
// file. Reading on every call (never caching) is what lets the page reconnect without a reload.
export function coreEndpoint(home: string): CoreEndpoint | null {
  const host = readHostFile(home);
  return host === null ? null : host.core;
}
```

`waitForHost` polls `readHostFile` every `300` ms, returns the first host whose `reachable(host.core.port)` is true, and returns `null` at the deadline.

- [ ] **Step 2: Delegate the bridge and drop the cached endpoint**

In `ShellBridge.ets`, replace the `HostProcess` import with `import { coreEndpoint, CoreEndpoint } from '../host/HostClient';` and `import { userHome } from './Home';`, delete the local `CoreEndpoint` interface, and make the method:

```ts
getCoreEndpoint(): CoreEndpoint | null {
  return coreEndpoint(userHome());
}
```

- [ ] **Step 3: Rebuild `Index.ets` around the host**

Stages become `Setup | Working | Waiting | Ready | Failed`. Add state `hostLost` and `copied`; add private `pollTimer = -1`, `waitingTimer = -1`, `loadedWebPort = 0`. Constants: `POLL_MS = 2000`, `CONNECT_TIMEOUT_MS = 1000`, `LAUNCHER_COMMAND = 'sh ~/.antumi/bin/antumi-host'`.

Bootstrap exports the runtime (as Task 4), then calls `tryConnect(CONNECT_TIMEOUT_MS)`:

```ts
private async tryConnect(timeoutMs: number): Promise<void> {
  const host = await waitForHost(userHome(), timeoutMs);
  if (host === null) {
    this.enterWaiting();
    return;
  }
  const running = host.core.version === undefined ? '未知' : host.core.version;
  if (running !== this.version) {
    this.enterWaiting();
    this.error = `宿主版本 ${running} 与界面 ${this.version} 不一致，请在终端重启 antumi-host`;
    return;
  }
  this.stopWaiting();
  this.error = '';
  this.load(host);
}
```

`enterWaiting()` sets `Stage.Waiting` and starts `setInterval(() => { void this.tryConnect(200); }, POLL_MS)` once; `stopWaiting()` clears it. `load(host)` (guarded against a second call while already `Ready`) builds `ShellBridge`, sets `webOrigin = http://127.0.0.1:${host.webPort}`, `webUrl = ${webOrigin}/`, records `loadedWebPort`, sets `Ready`, and starts `setInterval(() => this.pollHost(), POLL_MS)`.

`pollHost()` reads `host.json` on every tick: `null` → `hostLost = true`; otherwise `hostLost = false`, and if `host.webPort !== loadedWebPort` update `loadedWebPort`, `webOrigin`, `webUrl`, then `controller.loadUrl(webUrl)` once. `aboutToDisappear()` clears both timers.

The Ready view is the existing Stack with `Web`, the document-start `BOOTSTRAP` script, preview `onInterceptRequest`, and `onControllerAttached` registering the same proxy methods; remove the M0 overlay. When `hostLost`, show an overlay: `宿主已断开`, `在终端重新运行`, the command, and a copy button. The Waiting view keeps Task 4's command/copy/`重新检测` content, plus `this.error` when set.

- [ ] **Step 4: Drop the background task and its permission**

`EntryAbility.ets`: remove the `keepRunning`/`stopKeepingRunning` import, the `.then(...)` block and `onDestroy()`. `module.json5`: remove the `KEEP_BACKGROUND_RUNNING` permission line and the `backgroundModes` line; keep `launchType`.

- [ ] **Step 5: Delete the old process code**

```sh
rm packages/harmony-pc/entry/src/main/ets/host/HostProcess.ets packages/harmony-pc/entry/src/main/ets/host/Background.ets
```

- [ ] **Step 6: Build and install**

Run the Task 4 build command, then `hdc -t 127.0.0.1:35161 install -r entry/build/default/outputs/default/entry-default-signed.hap` and `hdc -t 127.0.0.1:35161 shell aa start -a EntryAbility -b app.antumi.pc`. Expected: `BUILD SUCCESSFUL`; the app opens.

- [ ] **Step 7: Check the five behaviors on the device**

1. With no host running, the app shows the Waiting page with the command — no crash and no `Failed` page.
2. Start the host in the terminal; within one poll interval the app loads the board by itself.
3. Stop the host; within one poll the disconnect overlay appears and the app stays alive; start it again and the overlay clears without reopening the app.
4. With the host stopped, corrupt `~/.antumi/host.json` (`printf '{' > ~/.antumi/host.json`); the app shows the overlay or Waiting, never crashes; restart the host to restore the file.
5. Restart the host without changing the port; the page is not reloaded (the board stays where it was) and the renderer reconnects. Then start it as `ANTUMI_WEB_PORT=18080 sh ~/.antumi/bin/antumi-host`; the page reloads exactly once against the new port.

Record one line per check in the commit message body.

- [ ] **Step 8: Commit**

```bash
git add packages/harmony-pc/entry/src/main/ets/host/HostClient.ets packages/harmony-pc/entry/src/main/ets/shell/ShellBridge.ets packages/harmony-pc/entry/src/main/ets/pages/Index.ets packages/harmony-pc/entry/src/main/ets/entryability/EntryAbility.ets packages/harmony-pc/entry/src/main/module.json5
git rm packages/harmony-pc/entry/src/main/ets/host/HostProcess.ets packages/harmony-pc/entry/src/main/ets/host/Background.ets
git commit -m "feat(harmony-pc): connect to a host the user started" -m "The app no longer starts or supervises the host. It exports the runtime, waits for host.json, and loads the renderer over loopback; the bridge re-reads the handshake on every call so a restarted host is picked up without an app restart, and ArkWeb reloads only when webPort changes."
```

---

### Task 7: Remove the in-sandbox exec path

**Files:**
- Delete: `packages/harmony-pc/entry/src/main/cpp/` (whole tree)
- Delete: `packages/harmony-pc/entry/libs/` (whole tree, including `arm64-v8a/libprobe_exec.so`)
- Delete: `packages/harmony-pc/entry/src/main/ets/setup/BrewProbe.ets`
- Modify: `packages/harmony-pc/entry/build-profile.json5`
- Modify: `packages/harmony-pc/entry/oh-package.json5`
- Delete: `packages/harmony-pc/entry/oh-package-lock.json5`

**Interfaces:**
- Produces: no native module, no `externalNativeOptions`, no `libhost_spawn.so` dependency, no exec helper. `EXEC-POLICY.md` and `M0.md` stay.

- [ ] **Step 1: Delete the native and probe code**

```sh
rm -rf packages/harmony-pc/entry/src/main/cpp packages/harmony-pc/entry/libs
rm packages/harmony-pc/entry/src/main/ets/setup/BrewProbe.ets
rm packages/harmony-pc/entry/oh-package-lock.json5
```

- [ ] **Step 2: Remove the build option and dependency**

In `entry/build-profile.json5`, delete the whole `buildOption` object (keep `buildOptionSet` and `targets`). In `entry/oh-package.json5`, delete the `dependencies` object so only the package metadata remains.

- [ ] **Step 3: Regenerate the lock file**

```sh
cd packages/harmony-pc/entry
/data/service/hnp/hmos-clt.org/hmos-clt_1.0.0/ohpm/bin/ohpm install
```

Expected: `entry/oh-package-lock.json5` is regenerated and contains no `libhost_spawn`.

- [ ] **Step 4: Confirm no exec path remains**

```sh
grep -rnE "libhost_spawn|spawnDetached|executableBinaryPaths|BrewProbe|HostProcess|host/Background" \
  packages/harmony-pc/entry/src packages/harmony-pc/entry/oh-package.json5 \
  packages/harmony-pc/entry/oh-package-lock.json5 packages/harmony-pc/entry/build-profile.json5
```

Expected: no matches.

- [ ] **Step 5: Rebuild clean**

```sh
rm -rf entry/build entry/.cxx
```

Then run the Task 4 build command from `packages/harmony-pc`. If the HAP still lists old libraries:

```sh
unzip -l entry/build/default/outputs/default/entry-default-signed.hap | grep -E 'libhost_spawn|libprobe_exec|libhost_child' || echo clean
```

Expected: `clean`.

- [ ] **Step 6: Commit**

```bash
git add -A packages/harmony-pc/entry
git commit -m "refactor(harmony-pc): remove the in-sandbox exec path" -m "The app no longer starts a process, so the native spawn shim, the native-child probe, the exec probe and the bundle-copy fallback have no purpose and would only mislead. EXEC-POLICY.md and M0.md keep the findings."
```

---

### Task 8: Document running the host from a terminal

**Files:**
- Create: `packages/harmony-pc/README.md`
- Create: `packages/harmony-pc/VERIFY.md`
- Modify: `CHANGELOG.md`

- [ ] **Step 1: Write the README**

Cover, in this order: what the app is (pure client; host runs outside the sandbox); prerequisites (HarmonyOS PC 2in1, full-disk permission, harmonybrew with node and git); build (`pnpm typecheck && pnpm test`, `node packages/harmony-pc/scripts/package.mjs`, the hvigor command, the `hdc install` command); first run (grant full-disk, wait for export, copy `sh ~/.antumi/bin/antumi-host` into the terminal); keeping it running (leave the terminal open, or run it in a background tab — login autostart is not implemented); stopping (Ctrl+C); upgrading (install the new HAP, restart the launcher, old versions pruned to new + previous); logs (`~/.antumi/logs/core.log`, `daemon.log`); troubleshooting (runtime not exported, incomplete runtime, node missing, version mismatch, host unreachable); security note (`host.json` is `0644` so the different-uid app can read it — same-user PC equivalent to the desktop build, a small exposure on a multi-user machine).

- [ ] **Step 2: Write `VERIFY.md`**

List V1–V5 from the spec §6 with, for each: what to run, the expected observation, and the stop condition. Include the V0 gate result pointer to `V0.md` and the V2 fallback (rawfile renderer + loopback WS only if HTTP fails and WS works; otherwise stop and reconsider B).

- [ ] **Step 3: Add the changelog line**

Under `## 未发布` → `### 新功能`, add:

```markdown
- 鸿蒙 PC：宿主在终端运行，应用连接本机运行的 Agent，关闭应用也不中断。
```

- [ ] **Step 4: Check the docs for secrets**

Run: `grep -rn "token" packages/harmony-pc/README.md packages/harmony-pc/VERIFY.md`
Expected: only statements that the token lives in `host.json` and is never shown; no value.

- [ ] **Step 5: Commit**

```bash
git add packages/harmony-pc/README.md packages/harmony-pc/VERIFY.md CHANGELOG.md
git commit -m "docs(harmony-pc): document running the host from a terminal" -m "Users need to know the host is a separate process, how to start and stop it, where the logs are, and how upgrades interact with a running host."
```

---

## Final verification

- [ ] `pnpm typecheck && pnpm test` from the repo root: all green.
- [ ] Task 4/6/7 hvigor builds: `BUILD SUCCESSFUL`.
- [ ] `packages/harmony-pc/V0.md` records both cross-uid directions passing.
- [ ] V1 and V2 observed during Task 5 and Task 6; V3–V5 run on the device per `packages/harmony-pc/VERIFY.md` after Task 8.
- [ ] `git status` shows no signing material, no token, and no stray build output added.
- [ ] Do not push.
