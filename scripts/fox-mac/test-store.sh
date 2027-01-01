#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
archive=${1:?Pass the unsigned xcarchive path}
tmp=$(mktemp -d apps/mac/.build/store-check.XXXXXX)
app="$tmp/FoxApp.app"
ditto "$archive/Products/Applications/FoxApp.app" "$app"
if [[ -d "$app/Contents/Resources/engine" ]]; then
  # A test identity keeps the data of the real app away from the test.
  plutil -replace CFBundleIdentifier -string "${FOX_STORE_TEST_ID:?Set FOX_STORE_TEST_ID to a new bundle identifier}" "$app/Contents/Info.plist"
  bash scripts/fox-mac/sign-store-engine.sh "$app"
else
  codesign --force --sign - --entitlements scripts/fox-mac/Store.entitlements "$app"
fi
codesign --verify --strict "$app"
codesign -d --entitlements - "$app"
start=$(date '+%Y-%m-%d %H:%M:%S')
"$app/Contents/MacOS/FoxApp" --hidden-self-test &
pid=$!
result=0
wait "$pid" || result=$?
/usr/bin/log show --start "$start" --style compact --predicate \
  "eventMessage CONTAINS 'FoxApp($pid)' AND eventMessage CONTAINS[c] 'deny' AND process != 'log'" > "$tmp/sandbox.log"
cat "$tmp/sandbox.log"
if grep -i "FoxApp($pid).*deny" "$tmp/sandbox.log"; then exit 1; fi
if [[ $result == 0 && -n ${2:-} ]]; then
  probe="$tmp/Probe.app"
  mkdir -p "$probe/Contents/MacOS"
  cp "$app/Contents/Info.plist" "$probe/Contents/"
  swiftc scripts/fox-mac/StoreATS.swift -o "$probe/Contents/MacOS/FoxApp"
  codesign --force --sign - --entitlements scripts/fox-mac/Store.entitlements "$probe"
  codesign --verify --strict "$probe"
  python3 scripts/fox-mac/test-store-ats.py "$probe/Contents/MacOS/FoxApp" "$2"
fi
exit "$result"
