#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
root=$PWD
d=$(mktemp -d)
trap 'cd "$root"; python3 -c "import shutil,sys; shutil.rmtree(sys.argv[1])" "$d"' EXIT
mkdir -p "$d/Sources/FoxKit" "$d/Tests/FoxKitTests"
cp apps/mac/FoxKit/Sources/FoxKit/*.swift apps/ios/Sources/Client*.swift "$d/Sources/FoxKit/"
cp apps/ios/Tests/*.swift "$d/Tests/FoxKitTests/"
if [[ ${FOX_KIT_LIVE:-1} == 1 ]]; then
  [[ -d apps/server/node_modules ]] || { echo "Install server workspace dependencies first"; exit 1; }
fi
cp apps/ios/Run.swift "$d/"
sips -s format jpeg assets/fox/icon-192x192.png --out "$d/photo.jpg" >/dev/null
cd "$d"
export FOX_KIT_LIVE=${FOX_KIT_LIVE:-1}
platform=$(xcrun --sdk macosx --show-sdk-platform-path)/Developer
flags=(-plugin-path "$(dirname "$(xcrun -f swiftc)")/../lib/swift/host/plugins/testing" -F "$platform/Library/Frameworks" -I "$platform/usr/lib" -L "$platform/usr/lib" -Xlinker -rpath -Xlinker "$platform/Library/Frameworks" -Xlinker -rpath -Xlinker "$platform/usr/lib")
xcrun swiftc -module-cache-path "$TMPDIR/FoxPhoneBuild/TestModules" -disable-sandbox -package-name Fox -swift-version 6 -enable-testing -emit-module -emit-library -module-name FoxKit Sources/FoxKit/*.swift -o libFoxKit.dylib
xcrun swiftc -module-cache-path "$TMPDIR/FoxPhoneBuild/TestModules" -disable-sandbox -package-name Fox "${flags[@]}" -I . -L . -lFoxKit Tests/FoxKitTests/*.swift Run.swift -o PhoneTests
if [[ $FOX_KIT_LIVE == 1 ]]; then python3 "$root/scripts/fox-ios/replay.py"; else ./PhoneTests; fi

cd "$root"
if ! runtime=$(bash scripts/fox-ios/runtime.sh 2>/dev/null) || [[ -z "$runtime" ]]; then
  echo "Skipping XCUITest (no accessible iOS simulator runtime)"
  exit 0
fi
device=$(xcrun simctl create "FoxApp UI test" "iPhone 16 Pro Max" "$runtime")
cleanup() {
  xcrun simctl shutdown "$device" >/dev/null 2>&1 || true
  xcrun simctl delete "$device"
  python3 -c 'import shutil,sys; shutil.rmtree(sys.argv[1])' "$d"
}
trap cleanup EXIT
xcrun simctl boot "$device"
xcrun simctl bootstatus "$device" -b
xcodebuild -project apps/ios/FoxApp.xcodeproj -scheme FoxAppUI -configuration Release \
  -destination "platform=iOS Simulator,id=$device" -parallel-testing-enabled NO \
  -derivedDataPath "${IOS_DERIVED_DATA:-$TMPDIR/FoxPhoneBuild}" \
  OTHER_SWIFT_FLAGS="-package-name Fox -disable-sandbox" CODE_SIGNING_ALLOWED=NO test
