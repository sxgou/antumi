#!/bin/sh
# Rebuild the patched Antumi for macOS 12 and install it in /Applications.
set -eu

ROOT=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
cd "$ROOT"

echo "== 1/6 patch =="
python3 scripts/patch-macos12.py

echo "== 2/6 pnpm install =="
npx --yes pnpm@12.5.1 install --no-frozen-lockfile

echo "== 3/6 Electron binary =="
if [ ! -f packages/desktop/node_modules/electron/path.txt ]; then
  (cd packages/desktop/node_modules/electron && node install.js)
fi

echo "== 4/6 build renderer/plugins =="
npx --yes pnpm@12.5.1 --filter @antumi/desktop run build

echo "== 5/6 bundle backend + package =="
if [ ! -d packages/desktop/build/linux-backend ]; then
  echo "WARN: packages/desktop/build/linux-backend is missing; SSH remote and WSL will not be offered." >&2
fi
node packages/desktop/scripts/bundle-backend.mjs --platform darwin
cd packages/desktop
CSC_IDENTITY_AUTO_DISCOVERY=false ./node_modules/.bin/electron-builder --mac --x64 --publish never

echo "== 6/6 install =="
osascript -e 'tell application "Antumi" to quit' 2>/dev/null || true
sleep 3
ditto dist/mac/Antumi.app /Applications/Antumi.app
open -a /Applications/Antumi.app
echo "Installed /Applications/Antumi.app"
