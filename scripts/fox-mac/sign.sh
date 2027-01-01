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

machos() {
  python3 - "$app/Contents" <<'PYTHON'
from pathlib import Path
import os
import sys

magic = {bytes.fromhex(header) for header in ("cefaedfe", "cffaedfe", "feedface", "feedfacf",
                                               "cafebabe", "bebafeca", "cafebabf", "bfbafeca")}
root = Path(sys.argv[1])
for directory, dirs, files in os.walk(root):
    if Path(directory) == root:
        dirs[:] = [name for name in dirs if name != "MacOS"]
    for name in files:
        file = Path(directory) / name
        if not file.is_symlink():
            with file.open("rb") as stream:
                if stream.read(4) in magic:
                    sys.stdout.buffer.write(os.fsencode(file) + bytes([0]))
PYTHON
}

nested=()
while IFS= read -r -d '' file; do
  [[ $(file -b "$file") == *Mach-O* ]] || continue
  if [[ ${3:-} == --hardened && "$file" == */engine/bin/node ]]; then
    sign --entitlements "$(dirname "$0")/node.entitlements.plist" "$file"
  else
    nested+=("$file")
  fi
done < <(machos)
if [[ ${#nested[@]} != 0 ]]; then sign "${nested[@]}"; fi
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
