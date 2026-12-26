#!/bin/bash
# Signs Fox.app on a Mac, inside out. usage: sign.sh <Fox.app> [identity]
# macOS ties Accessibility and Screen Recording to the signature. The default ad hoc signature
# changes with every build, so those permissions are lost; a certificate keeps them.
set -euo pipefail
app=$1
identity=${2:--}
sign() { codesign --force --timestamp=none --sign "$identity" "$@"; }

nested=()
while IFS= read -r -d '' file; do
  [[ $(file -b "$file") == *Mach-O* ]] && nested+=("$file")
done < <(find "$app/Contents" -type f ! -path "$app/Contents/MacOS/*" -print0)
sign "${nested[@]}"
find "$app/Contents" -depth -type d \( -name '*.app' -o -name '*.framework' \) -print0 |
  while IFS= read -r -d '' bundle; do sign "$bundle"; done
sign "$app"
codesign --verify --deep --strict "$app"
