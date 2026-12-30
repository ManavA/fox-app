#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
mkdir -p apps/mac/.build
if [[ ! -f apps/mac/Vendor/Ghostty/libghostty-vt.a ]]; then
  scripts/fox-mac/build-ghostty-vt.sh
fi
if [[ -d ../term-pictures/replays ]]; then
  export FOX_CASES="${FOX_CASES:-$PWD/../term-pictures/replays}"
  export FOX_PICTURES="${FOX_PICTURES:-$PWD/apps/mac/.build/term-pictures}"
  mkdir -p "$FOX_PICTURES"
fi
if [[ ! -x apps/server/node_modules/.bin/vp ]]; then
  pnpm --filter t3... install --frozen-lockfile --store-dir "$PWD/apps/mac/.build/term-store"
fi
(cd apps/server && node_modules/.bin/vp pack > ../mac/.build/term-bundle.log)
cd apps/mac
export FOX_BENCH=1 FOX_TERM_LIVE=1 CLANG_MODULE_CACHE_PATH="$PWD/.build/modules"
swift test --scratch-path "${TMPDIR:-/tmp/}fox-term-round2" -c release --disable-sandbox --build-system native --no-parallel --filter 'FoxTermTests|liveTerminal'
