#!/bin/bash
set -euo pipefail
source=${1:?Pass the folder with the built product}/Fox_FoxMac.bundle
target=${2:?Pass the Resources folder}/Fox_FoxMac.bundle
for file in Localizable.xcstrings ToolWords.json DeviceStream.js DeviceStream-LICENSES.txt ProjectArtwork/Lucide.json ProjectArtwork/SourceControl/github.svg; do
  if [[ ! -f "$source/$file" ]]; then
    echo "error: Fox_FoxMac.bundle has no $file" >&2
    exit 1
  fi
done
mkdir -p "$target"
ditto "$source" "$target"
guide=$(cd "$(dirname "${BASH_SOURCE[0]}")/../../docs/user" && pwd)
rm -rf "$target/Guide"
mkdir -p "$target/Guide/images"
cp "$guide"/*.md "$target/Guide/"
cp "$guide"/images/* "$target/Guide/images/"
cat >"$target/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>com.foxapp.mac.resources</string>
<key>CFBundleName</key><string>Fox_FoxMac</string>
<key>CFBundlePackageType</key><string>BNDL</string>
<key>CFBundleShortVersionString</key><string>1.0</string>
<key>CFBundleVersion</key><string>1</string>
</dict></plist>
PLIST
