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
for name in ("npm", "npx"):
    (resources / "engine/bin" / name).unlink()
PYTHON
for program in bin/codex bin/codex-code-mode-host codex-path/rg; do
  install -m755 "$vendor/$program" "$resources/engine/bin/"
done
cp "$scripts/Codex-LICENSE" "$resources/engine/Codex-LICENSE"
# Node looks for this file in every folder above, and the sandbox refuses the folders outside the app.
echo '{}' > "$resources/engine/package.json"
