#!/bin/bash
# Signs Fox.app on a Mac, inside out. usage: sign.sh <Fox.app> [identity] [--hardened]
# macOS ties Accessibility and Screen Recording to the signature. The default ad hoc signature
# changes with every build, so those permissions are lost; a certificate keeps them.
# --hardened adds what Apple's notarization needs: the hardened runtime and a secure timestamp.
set -euo pipefail
app=$1
identity=${2:--}
options=(--timestamp=none)
entitled=()
if [[ ${3:-} == --hardened ]]; then
  options=(--timestamp --options runtime)
  entitled=(--entitlements "$(cd "$(dirname "$0")" && pwd)/entitlements.plist")
fi
sign() { codesign --force "${options[@]}" --sign "$identity" "$@"; }

nested=()
while IFS= read -r -d '' file; do
  [[ $(file -b "$file") == *Mach-O* ]] && nested+=("$file")
done < <(find "$app/Contents" -type f ! -path "$app/Contents/MacOS/*" -print0)
sign "${nested[@]}"
find "$app/Contents" -depth -type d -name '*.framework' -print0 |
  while IFS= read -r -d '' bundle; do sign "$bundle"; done
# bash 3.2 on macOS treats an empty array as unset.
find "$app/Contents" -depth -type d -name '*.app' -print0 |
  while IFS= read -r -d '' bundle; do sign ${entitled[@]+"${entitled[@]}"} "$bundle"; done
sign ${entitled[@]+"${entitled[@]}"} "$app"
codesign --verify --deep --strict "$app"
if [[ ${3:-} == --hardened && -d $app/Contents/Resources/decision-runner ]]; then
  python3 "$(dirname "$0")/decision_runner.py" verify-signatures "$app"
fi
