#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../../apps/mac"
out="$PWD/.build/release"
if [[ ! -f Vendor/Ghostty/libghostty-vt.a ]]; then
  echo "Run scripts/fox-mac/build-ghostty-vt.sh first." >&2
  exit 1
fi
if [[ "${FOX_DIRECT_BUILD:-0}" == 1 ]]; then
  obj="$PWD/.build/native-objects"
  mkdir -p "$obj" "$out"
  export TMPDIR="$obj" CLANG_MODULE_CACHE_PATH="$obj/cache"
  flags=(-Xfrontend -disable-sandbox -target arm64-apple-macosx14 -swift-version 6 -package-name Fox -O -whole-module-optimization -I "$obj" -I Sources/CGhostty/include)
  clang -target arm64-apple-macosx14 -O2 -I Sources/CGhostty/include -c Sources/CGhostty/bridge.c -o "$obj/bridge.o"
  swiftc "${flags[@]}" -emit-module -emit-object -module-name FoxKit FoxKit/Sources/FoxKit/*.swift -o "$obj/FoxKit.o"
  swiftc "${flags[@]}" -emit-module -emit-object -module-name FoxTerm Sources/FoxTerm/*.swift -o "$obj/FoxTerm.o"
  swiftc "${flags[@]}" -module-name FoxMac Sources/FoxMac/*.swift "$obj"/{bridge,FoxKit,FoxTerm}.o -LVendor/Ghostty -lghostty-vt -lz -o "$obj/FoxMac"
  binary="$obj/FoxMac"
else
  flags=(--disable-sandbox --build-system native --scratch-path "${TMPDIR:-/tmp}/fox-mac-bundle" -c release)
  swift build "${flags[@]}" --product FoxMac
  binary="$(swift build "${flags[@]}" --show-bin-path)/FoxMac"
fi
bundle="$out/Fox Native.app"
contents="$bundle/Contents"
mkdir -p "$contents/MacOS" "$contents/Resources"
install -m755 "$binary" "$contents/MacOS/FoxMac"
cp ../../assets/fox/macos/AppIcon.icns "$contents/Resources/"
cp ../mobile/assets/context-chip-icons/provider-*.png "$contents/Resources/"
cp ../mobile/assets/antigravity.png "$contents/Resources/provider-antigravity.png"
cp Resources/provider-grok.svg "$contents/Resources/"
cp ../../LICENSE "$contents/Resources/Fox-LICENSE"
cp Vendor/Ghostty/LICENSE "$contents/Resources/Ghostty-LICENSE"
cat >"$contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>com.foxapp.native</string>
<key>CFBundleName</key><string>Fox Native</string>
<key>CFBundleExecutable</key><string>FoxMac</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleIconFile</key><string>AppIcon.icns</string>
<key>CFBundleVersion</key><string>2</string>
<key>CFBundleShortVersionString</key><string>0.2</string>
<key>LSMinimumSystemVersion</key><string>14.0</string>
<key>NSHighResolutionCapable</key><true/>
<key>NSPrincipalClass</key><string>NSApplication</string>
<key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
</dict></plist>
PLIST
plutil -lint "$contents/Info.plist"
codesign --force --sign - "$bundle"
codesign --verify --strict "$bundle"
echo "$bundle"
