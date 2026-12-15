# Antumi 0.23.3-beta.1 on macOS 12 (Monterey)

This is a locally patched build of Antumi for an Intel Mac on macOS 12.7.6
(MacPro6,1). Upstream uses Electron 44.12.1, which requires macOS 13. This build
keeps Monterey by pinning Electron 43.9.1 and disabling the self-updater on
macOS < 13. It is based on upstream 0.23.3-beta.1 with the macOS 12 patches
re-applied.

## Why the official build does not run on macOS 12

- `packages/desktop/package.json` uses `electron 44.12.1`; Electron 44 dropped
  macOS 12.
- The Electron framework's `minos` is 13.0, and the app declares the same
  minimum.
- The app ships its own updater that can replace the bundle with an official
  release; those releases are also Electron 44+.

## What was changed

| File | Change |
|---|---|
| `packages/desktop/package.json` | `electron 44.12.1` → `43.9.1` |
| `packages/desktop/electron-builder.yml` | `mac.minimumSystemVersion: "12.0"` |
| `packages/desktop/src/main/index.ts` | Do not construct `AppUpdater` on macOS < 13 (official releases cannot run here) |
| `packages/desktop/scripts/bundle-backend.mjs` | Skip the redundant `build-plugins` run when `packages/dsh-runtime/dist/runtime.tgz` already exists (local build convenience) |
| `pnpm-lock.yaml` | Updated by `pnpm install` |

Apply them with:

```sh
python3 scripts/patch-macos12.py
```

## SSH remote servers and WSL

The SSH remote backend (`docs/REMOTE.md`) needs the Linux backend archives in
`packages/desktop/build/linux-backend/`, packed on Linux by upstream CI. A
macOS-only build without them simply offers neither SSH remote nor WSL. For a
local build, copy `Contents/Resources/linux-backend` from the official
0.23.3-beta.1 macOS DMG into `packages/desktop/build/linux-backend/` before
packaging; the folder is ignored by git and stays in this workspace.

## Compatibility checks

- Electron 43.9.1, Mach-O `minos` 12.0.
- `node-pty` prebuilt `darwin-x64` has `LC_VERSION_MIN_MACOSX 10.7`; a real
  `pty.spawn('/bin/echo', ...)` test under Electron 43 passed.
- The packaged app starts, the renderer loads, and `daemon.mjs` + `core.mjs`
  run on macOS 12.7.6.
- Installed copy: `/Applications/Antumi.app`.

## Build

Prerequisites: Node 22.13+, pnpm 12.5.1, Xcode command line tools, network access
to npm and GitHub releases.

```sh
cd /Users/mac/Documents/软件开发/antumi-macos12

python3 scripts/patch-macos12.py

# Use the exact pnpm version pinned in package.json.
npx --yes pnpm@12.5.1 install --no-frozen-lockfile

# pnpm may not run Electron's postinstall; fetch the binary if needed.
if [ ! -f packages/desktop/node_modules/electron/path.txt ]; then
  (cd packages/desktop/node_modules/electron && node install.js)
fi

# Renderer, plugins, and the dsh runtime.
npx --yes pnpm@12.5.1 --filter @antumi/desktop run build

# Backend bundles + node-pty prebuild.
node packages/desktop/scripts/bundle-backend.mjs --platform darwin

# Package. The project's afterPack hook ad-hoc signs the app.
cd packages/desktop
CSC_IDENTITY_AUTO_DISCOVERY=false ./node_modules/.bin/electron-builder --mac --x64 --publish never
```

Or run `scripts/build-install-macos12.sh`.

The x64 DMG is written to:

```text
packages/desktop/dist/Antumi-0.23.3-beta.1-macos-x64.dmg
```

`electron-builder` may also build an arm64 DMG because the config lists both
architectures; only the x64 one is used on this Mac.

## Install

```sh
osascript -e 'tell application "Antumi" to quit' 2>/dev/null || true
sleep 2
ditto packages/desktop/dist/mac/Antumi.app /Applications/Antumi.app
open -a /Applications/Antumi.app
```

## Known limitations

- **No official updates on macOS 12**: `AppUpdater` is disabled there. Official
  releases are Electron 44+ and will not launch on Monterey.
- This is upstream **0.23.3-beta.1**; expect beta behavior.
- The app is **ad-hoc signed and not notarized** (same as upstream's macOS
  builds). Locally built copies have no quarantine; if you distribute the DMG,
  users must allow it in Gatekeeper.
- The built-in browser uses Electron 43's Chromium (150), which still supports
  macOS 12.
- If upstream changes the source lines the patch script matches, it exits with an
  error instead of applying a wrong change.

## Local paths

| What | Path |
|---|---|
| Source / build workspace | `/Users/mac/Documents/软件开发/antumi-macos12` |
| Installed app | `/Applications/Antumi.app` |
| App data | `~/.antumi`, `~/Library/Application Support/Antumi` |
| Patch script | `scripts/patch-macos12.py` |
| Build/install script | `scripts/build-install-macos12.sh` |
| x64 DMG | `packages/desktop/dist/Antumi-0.23.3-beta.1-macos-x64.dmg` |
