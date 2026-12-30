#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
archive=${1:?Pass the unsigned xcarchive path}
tmp=$(mktemp -d apps/mac/.build/store-check.XXXXXX)
app="$tmp/Fox.app"
ditto "$archive/Products/Applications/Fox.app" "$app"
codesign --force --sign - --entitlements scripts/fox-mac/Store.entitlements "$app"
codesign --verify --strict "$app"
codesign -d --entitlements - "$app"
start=$(date '+%Y-%m-%d %H:%M:%S')
"$app/Contents/MacOS/Fox" --hidden-self-test &
pid=$!
result=0
wait "$pid" || result=$?
/usr/bin/log show --start "$start" --style compact --predicate \
  "eventMessage CONTAINS 'Fox($pid)' AND eventMessage CONTAINS[c] 'deny'" > "$tmp/sandbox.log"
cat "$tmp/sandbox.log"
if grep -i "Fox($pid).*deny" "$tmp/sandbox.log"; then exit 1; fi
exit "$result"
