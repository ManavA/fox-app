#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../../apps/mac"
export FOX_MAC_LIVE=1
export FOX_MAC_PICTURES="${FOX_MAC_PICTURES:-$PWD/../../../app-pictures3}"
swift test --scratch-path "${TMPDIR%/}/fox-app-round3-pictures" --disable-sandbox --build-system native --no-parallel --filter FoxMacTests.liveReplay
