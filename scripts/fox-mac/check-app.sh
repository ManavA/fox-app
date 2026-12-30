#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
mkdir -p apps/mac/.build
if [[ ! -x apps/server/node_modules/.bin/vp || ! -d infra/relay/node_modules/@t3tools/contracts ]]; then
  pnpm --filter t3... --filter t3code-relay... install --frozen-lockfile --store-dir "$PWD/apps/mac/.build/term-store"
fi
(cd apps/server && node_modules/.bin/vp pack > ../mac/.build/check-server.log)
cd apps/mac
scratch="${TMPDIR%/}/fox-app-round4-release"
flags=(--disable-sandbox --build-system native --scratch-path "$scratch" -c release)
swift build "${flags[@]}" --product FoxMac
bin=$(swift build "${flags[@]}" --show-bin-path)
python3 - "$bin/FoxMac" <<'PY'
import subprocess, sys, time
start = time.perf_counter()
with subprocess.Popen([sys.argv[1], "--measure-welcome"], stdout=subprocess.PIPE) as child:
    if child.stdout.readline().strip() != b"welcome rendered":
        raise SystemExit("Launch probe failed")
    print("Launch to first offscreen welcome bitmap (ms)", round((time.perf_counter()-start)*1000, 2))
    print(child.stdout.readline().decode().strip())
    if child.wait(timeout=10):
        raise SystemExit("Launch probe failed to exit")
PY
export FOX_MAC_LIVE=1 FOX_TERM_LIVE=1 FOX_KIT_LIVE=1 FOX_BENCH=1 FOX_KIT_LOAD=1
unset FOX_MAC_PICTURES FOX_SERVER_ENTRY
if [[ -d ../../../term-pictures/replays ]]; then
  export FOX_CASES="$PWD/../../../term-pictures/replays" FOX_PICTURES="$PWD/.build/term-pictures"
  mkdir -p "$FOX_PICTURES"
else
  echo "Terminal replay fixtures absent. Set FOX_CASES and FOX_PICTURES to include them."
fi
swift test "${flags[@]}" --no-parallel
