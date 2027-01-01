#!/bin/bash
# Signs the App Store app with the engine, inside out. usage: sign-store-engine.sh <app> [identity] [list]
# With "list" it only prints every program and its entitlements file.
set -euo pipefail
app=$1
identity=${2:--}
scripts=$(cd "$(dirname "$0")" && pwd)
options=(--timestamp=none)
if [[ $identity != - ]]; then options=(--timestamp --options runtime); fi
find "$app/Contents/Resources" -type f -print0 | while IFS= read -r -d '' file; do
  kind=$(file -b "$file")
  [[ $kind == *Mach-O* ]] || continue
  entitlements=
  if [[ $kind == *executable* ]]; then
    case ${file##*/} in
    node | codex | codex-code-mode-host) entitlements=StoreEngineJIT.entitlements ;;
    *) entitlements=StoreEngineHelper.entitlements ;;
    esac
  fi
  if [[ ${3:-} == list ]]; then
    printf '%s\t%s\n' "${file#"$app/"}" "${entitlements:-none (library)}"
  else
    codesign --force "${options[@]}" ${entitlements:+--entitlements "$scripts/$entitlements"} --sign "$identity" "$file"
  fi
done
if [[ ${3:-} == list ]]; then
  printf '%s\t%s\n' "Contents/MacOS/$(defaults read "$(cd "$app" && pwd)/Contents/Info" CFBundleExecutable)" StoreEngine.entitlements
  exit 0
fi
codesign --force "${options[@]}" --entitlements "${FOX_STORE_ENTITLEMENTS:-$scripts/StoreEngine.entitlements}" --sign "$identity" "$app"
codesign --verify --deep --strict "$app"
