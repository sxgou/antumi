#!/usr/bin/env python3
"""Patch Antumi 0.23.3-beta.1 to build and run on macOS 12 (Monterey).

Upstream uses Electron 44.12.1 (macOS 13+). This pins Electron 43.9.1, declares
macOS 12.0 as the minimum, and disables the self-updater on macOS < 13.

Run from the repo root:

    python3 scripts/patch-macos12.py

Idempotent: already-patched files are left alone.
"""
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent


def replace(path, old, new, note):
    p = ROOT / path
    text = p.read_text()
    if new in text and old not in text:
        print(f"  skip  {path}: {note}")
        return
    if old not in text:
        sys.exit(f"ERROR: {path}: pattern not found for: {note}")
    p.write_text(text.replace(old, new, 1))
    print(f"  patch {path}: {note}")


def main():
    print("Patching Antumi for macOS 12 (Electron 43.9.1, minimum 12.0)")

    p = ROOT / "packages/desktop/package.json"
    text = p.read_text()
    if '"electron": "43.9.1"' in text:
        print("  skip  packages/desktop/package.json: pin Electron 43.9.1")
    else:
        updated, count = re.subn(r'"electron": "[^"]+"', '"electron": "43.9.1"', text, count=1)
        if count != 1:
            sys.exit("ERROR: packages/desktop/package.json: electron dependency not found")
        p.write_text(updated)
        print("  patch packages/desktop/package.json: pin Electron 43.9.1")

    p = ROOT / "packages/desktop/electron-builder.yml"
    text = p.read_text()
    anchor = "  category: public.app-category.developer-tools\n"
    if "minimumSystemVersion:" not in text:
        if anchor not in text:
            sys.exit("ERROR: electron-builder.yml mac category changed")
        p.write_text(text.replace(anchor, anchor + '  minimumSystemVersion: "12.0"\n', 1))
        print("  patch packages/desktop/electron-builder.yml: minimumSystemVersion 12.0")
    else:
        print("  skip  packages/desktop/electron-builder.yml: minimumSystemVersion present")

    p = ROOT / "packages/desktop/src/main/index.ts"
    text = p.read_text()
    if "macOSMajor" not in text:
        old = (
            "const updateApi = process.env.ANTUMI_UPDATE_API\n"
            "const updater = app.isPackaged || updateApi ? new AppUpdater({"
        )
        new = (
            "const updateApi = process.env.ANTUMI_UPDATE_API\n"
            "// This build targets macOS 12: official releases use Electron 44+ and cannot run on Monterey.\n"
            "const macOSMajor = process.platform === 'darwin'\n"
            "  ? Number((process as NodeJS.Process & { getSystemVersion?: () => string }).getSystemVersion?.()?.split('.')[0] ?? 0)\n"
            "  : 0\n"
            "const updater = (app.isPackaged || updateApi) && !(process.platform === 'darwin' && macOSMajor > 0 && macOSMajor < 13) ? new AppUpdater({"
        )
        if old not in text:
            sys.exit("ERROR: index.ts updater block changed")
        p.write_text(text.replace(old, new, 1))
        print("  patch packages/desktop/src/main/index.ts: disable updater on macOS < 13")
    else:
        print("  skip  packages/desktop/src/main/index.ts: updater guard present")

    p = ROOT / "packages/desktop/scripts/bundle-backend.mjs"
    text = p.read_text()
    if "packages/dsh-runtime/dist/runtime.tgz')))" not in text:
        old = "await import('../../../scripts/build-plugins.mjs')\n"
        new = (
            "if (!existsSync(path.join(repo, 'packages/dsh-runtime/dist/runtime.tgz'))) {\n"
            "  await import('../../../scripts/build-plugins.mjs')\n"
            "}\n"
        )
        if old not in text:
            sys.exit("ERROR: bundle-backend.mjs build-plugins import changed")
        p.write_text(text.replace(old, new, 1))
        print("  patch packages/desktop/scripts/bundle-backend.mjs: skip redundant build-plugins")
    else:
        print("  skip  packages/desktop/scripts/bundle-backend.mjs: skip guard present")

    print("Done. Then run scripts/build-install-macos12.sh or the commands in README-macos12.md.")


if __name__ == "__main__":
    main()
