#!/bin/bash
set -euo pipefail
if [[ $# != 2 || ! $1 =~ ^[0-9]+\.[0-9]+\.[0-9]+$ || ! $2 =~ ^[1-9][0-9]*$ ]]; then
  echo "Usage: $0 MAJOR.MINOR.PATCH BUILD" >&2
  exit 2
fi
bundle_id=com.foxapp.mac
cd "$(dirname "$0")/../../apps/mac"
scripts="$PWD/../../scripts/fox-mac"
out="$PWD/.build/store"
scratch=${FOX_STORE_SCRATCH:-$(mktemp -d -t fox-store)}
mkdir -p "$out"
export FOX_TOOLS="$PWD/.build/zig"
archs=(arm64 x86_64)
edition=(-Xswiftc -DFOX_STORE)
# FOX_STORE_ENGINE=1 puts the engine and Codex into the app. Both are only for Apple silicon.
if [[ ${FOX_STORE_ENGINE:-0} == 1 ]]; then
  archs=(arm64)
  edition+=(-Xswiftc -DFOX_STORE_ENGINE)
  if [[ ${FOX_STORE_EXPORT:-0} == 1 ]]; then
    echo "Sign the edition with the engine with sign-store-engine.sh." >&2
    exit 2
  fi
fi
for arch in "${archs[@]}"; do
  vt="$out/vt-$arch"
  target=${arch/arm64/aarch64}
  if [[ ! -f "$vt/libghostty-vt.a" || "$scripts/build-ghostty-vt.sh" -nt "$vt/libghostty-vt.a" ||
        ../../native/libghostty-vt/VERSION -nt "$vt/libghostty-vt.a" ]]; then
    FOX_VT_DIRECT_ONLY=1 FOX_VT_ARCH="$target" FOX_VT_OUT="$vt" bash "$scripts/build-ghostty-vt.sh"
  fi
  lipo -verify_arch "$arch" "$vt/libghostty-vt.a"
  if nm -u "$vt/libghostty-vt.a" | grep -E '^_(__ulock_|fstat|shm_|openat|unlinkat)'; then
    echo "Unexpected terminal system dependency" >&2
    exit 1
  fi
  flags=(--disable-sandbox --build-system native --scratch-path "$scratch" --arch "$arch"
    -c release --product FoxMac "${edition[@]}")
  FOX_VT_DIR="$vt" swift build "${flags[@]}"
  bin=$(FOX_VT_DIR="$vt" swift build "${flags[@]}" --show-bin-path)
  cp "$bin/FoxMac" "$out/Fox-$arch"
  products="$bin"
done
python3 "$scripts/theme-licenses.py" "$out/third-party-licenses.json"
lipo -create "${archs[@]/#/$out/Fox-}" -output "$out/Fox"
archive="$out/FoxApp-$1-$2.xcarchive"
signing=(CODE_SIGNING_ALLOWED=NO)
if [[ ${FOX_STORE_EXPORT:-0} == 1 ]]; then
  signing=(DEVELOPMENT_TEAM="${FOX_TEAM_ID:?Set FOX_TEAM_ID for automatic signing}" -allowProvisioningUpdates)
fi
info_plist="$scripts/Store-Info.plist"
if [[ ${FOX_STORE_ENGINE:-0} == 1 ]]; then
  info_plist="$(cd "$scratch" && pwd)/Store-Info.plist"
  cp "$scripts/Store-Info.plist" "$info_plist"
  plutil -insert CFBundleDocumentTypes -json \
    '[{"CFBundleTypeName":"Folder","CFBundleTypeRole":"Viewer","LSHandlerRank":"None","LSItemContentTypes":["public.folder"]}]' "$info_plist"
fi
xcodebuild archive -project "$scripts/Store.xcodeproj" -scheme FoxApp -configuration Release \
  -destination 'generic/platform=macOS' -derivedDataPath "$scratch/DerivedData" \
  -archivePath "$scratch/Fox.xcarchive" PRODUCT_BUNDLE_IDENTIFIER="$bundle_id" INFOPLIST_FILE="$info_plist" \
  MARKETING_VERSION="$1" CURRENT_PROJECT_VERSION="$2" FOX_PRODUCT="$out/Fox" FOX_PRODUCTS="$products" \
  FOX_CONNECT_PUBLISHABLE_KEY="${T3CODE_CLERK_PUBLISHABLE_KEY:-}" \
  FOX_CONNECT_OAUTH_CLIENT_ID="${T3CODE_CLERK_CLI_OAUTH_CLIENT_ID:-}" \
  FOX_CONNECT_RELAY_URL="${T3CODE_RELAY_URL:-}" \
  ARCHS="${archs[*]}" "${signing[@]}"
plutil -lint "$scratch/Fox.xcarchive/Info.plist"
# Keep each archive intact, including its matching signature and symbols.
if [[ -e "$archive" ]]; then mv "$archive" "$out/FoxApp-$1-$2-before-$(date +%s).xcarchive"; fi
ditto "$scratch/Fox.xcarchive" "$archive"
contents="$archive/Products/Applications/FoxApp.app/Contents"
dsymutil "$contents/MacOS/FoxApp" -o "$archive/dSYMs/FoxApp.app.dSYM"
if [[ ${FOX_STORE_ENGINE:-0} == 1 ]]; then
  (cd ../.. && FOX_MAC_WEB=1 node_modules/.bin/vp run --filter t3 build)
  bash "$scripts/stage-store-engine.sh" "$contents/Resources" "${FOX_ENGINE_BUILD_DIR:-$PWD/.build/engine-helpers}"
  bash "$scripts/sign-store-engine.sh" "$archive/Products/Applications/FoxApp.app" - list > "$archive/programs.tsv"
fi
plutil -lint "$contents/Info.plist" "$contents/Resources/PrivacyInfo.xcprivacy"
if plutil -extract LSEnvironment xml1 -o /dev/null "$contents/Info.plist" >/dev/null 2>&1; then
  echo "The store app must not have LSEnvironment, the data folders of a test app." >&2
  exit 1
fi
for arch in "${archs[@]}"; do
  lipo -verify_arch "$arch" "$contents/MacOS/FoxApp"
done
echo "$archive"
if [[ ${FOX_STORE_EXPORT:-0} == 1 ]]; then
  xcodebuild -exportArchive -archivePath "$archive" -allowProvisioningUpdates \
    -exportPath "$out/export-$1-$2" -exportOptionsPlist "$scripts/Store-Export.plist"
fi
