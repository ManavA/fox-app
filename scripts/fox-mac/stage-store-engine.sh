#!/bin/bash
# Puts the engine and Codex into the App Store app. usage: stage-store-engine.sh <Resources> <tools>
# FOX_STORE_CODEX is the unpacked npm package @openai/codex for darwin-arm64.
set -euo pipefail
scripts=$(cd "$(dirname "$0")" && pwd)
resources=$1
vendor="${FOX_STORE_CODEX:?Unpack @openai/codex-darwin-arm64 and set FOX_STORE_CODEX to it}/vendor/aarch64-apple-darwin"
bash "$scripts/stage-engine.sh" "$resources" "$2"
# The sandbox refuses terminals and computer control, and the App Store refuses installers.
python3 - "$resources" <<'PYTHON'
from pathlib import Path
import shutil
import sys

resources = Path(sys.argv[1])
for name in ("computer-control", "terminal-host", "engine/lib"):
    shutil.rmtree(resources / name)
# What only other agents and terminals load.
unused = ["@cursor/sdk-darwin-arm64", "node-pty/prebuilds"]
for name in unused:
    found = list((resources / "engine/node_modules/.pnpm").glob(f"*/node_modules/{name}"))
    real = [path for path in found if not path.is_symlink()]
    if not real:
        sys.exit(f"Could not find {name}.")
    for path in real:
        shutil.rmtree(path)
for path in (resources / "engine/node_modules").rglob("*"):
    if path.is_symlink() and not path.exists():
        path.unlink()
for name in ("npm", "npx"):
    (resources / "engine/bin" / name).unlink()
PYTHON
for program in bin/codex bin/codex-code-mode-host codex-path/rg; do
  install -m755 "$vendor/$program" "$resources/engine/bin/"
done
cp "$scripts/Codex-LICENSE" "$resources/engine/Codex-LICENSE"
# Node looks for this file in every folder above, and the sandbox refuses the folders outside the app.
echo '{}' > "$resources/engine/package.json"
# In the sandbox the tools in /usr/bin only say "cannot be used within an App Sandbox". These say what to do.
mkdir -p "$resources/engine/no-tools"
install -m755 "$scripts/no-developer-tools.sh" "$resources/engine/no-tools/git"
for tool in python3 pip3 make clang swift; do ln -s git "$resources/engine/no-tools/$tool"; done
