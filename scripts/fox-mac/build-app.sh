#!/bin/bash
set -euo pipefail
scripts=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$scripts/../.." && pwd)
cd "$repo/apps/mac"
out="$PWD/.build/release"
if [[ -n ${FOX_MAC_RELEASE_VERSION:-} && -n ${FOX_MAC_TEST_HOME:-} ]]; then
  echo "FOX_MAC_TEST_HOME is for test apps, never for a release." >&2
  exit 2
fi
if [[ ! -f Vendor/Ghostty/libghostty-vt.a ]]; then
  echo "Run scripts/fox-mac/build-ghostty-vt.sh first." >&2
  exit 1
fi
# Set FOX_MAC_RELEASE_VERSION to build the Developer ID release identity.
release_version=${FOX_MAC_RELEASE_VERSION:-}
bundle_id=com.foxapp.native
version=0.2
if [[ -n $release_version ]]; then
  if [[ ! $release_version =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-beta\.(0|[1-9][0-9]*))?$ ]]; then
    echo "FOX_MAC_RELEASE_VERSION must be MAJOR.MINOR.PATCH or MAJOR.MINOR.PATCH-beta.NUMBER." >&2
    exit 2
  fi
  bundle_id=com.foxapp.desktop
  version=${release_version%%-*}
  out="$PWD/.build/distribution"
fi
# The server, the web pages and the About page of a build that is no release say this version.
build_version=${release_version:-${FOX_MAC_BUILD_VERSION:-}}
if [[ ! $build_version =~ ^([0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?)?$ ]]; then
  echo "FOX_MAC_BUILD_VERSION must be a version such as 2.0.0-beta.6.1." >&2
  exit 2
fi
flags=(--disable-sandbox --build-system native --scratch-path "${FOX_MAC_SWIFT_SCRATCH:-${TMPDIR:-/tmp}/fox-mac-bundle}" -c release)
swift build "${flags[@]}" --product FoxMac
binary="$(swift build "${flags[@]}" --show-bin-path)/FoxMac"
mkdir -p "$out"
bundle="$out/Fox.app"
staging=$(mktemp -d "$out/.fox-app.XXXXXX")
trap 'if [[ -n "${staging:-}" ]]; then python3 -c "import shutil,sys; shutil.rmtree(sys.argv[1])" "$staging"; fi' EXIT
contents="$staging/Fox.app/Contents"
mkdir -p "$contents/MacOS" "$contents/Resources"
install -m755 "$binary" "$contents/MacOS/FoxMac"
cp ../../assets/fox/macos/AppIcon.icns "$contents/Resources/"
cp ../mobile/assets/context-chip-icons/provider-*.png "$contents/Resources/"
cp ../mobile/assets/antigravity.png "$contents/Resources/provider-antigravity.png"
bash "$scripts/copy-resources.sh" "$(dirname "$binary")" "$contents/Resources"
cp Resources/provider-grok.svg "$contents/Resources/"
cp ../../LICENSE "$contents/Resources/Fox-LICENSE"
cp Vendor/Ghostty/LICENSE "$contents/Resources/Ghostty-LICENSE"
cat >"$contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>$bundle_id</string>
<key>CFBundleName</key><string>Fox</string>
<key>CFBundleExecutable</key><string>FoxMac</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleURLTypes</key><array><dict><key>CFBundleURLName</key><string>Fox prompt link</string><key>CFBundleURLSchemes</key><array><string>fox-app</string></array></dict></array>
<key>CFBundleDocumentTypes</key><array><dict><key>CFBundleTypeName</key><string>Folder</string><key>CFBundleTypeRole</key><string>Viewer</string><key>LSHandlerRank</key><string>None</string><key>LSItemContentTypes</key><array><string>public.folder</string></array></dict></array>
<key>CFBundleIconFile</key><string>AppIcon.icns</string>
<key>CFBundleVersion</key><string>$version</string>
<key>CFBundleShortVersionString</key><string>$version</string>
<key>LSMinimumSystemVersion</key><string>14.0</string>
<key>NSScreenCaptureUsageDescription</key><string>Fox uses screen capture when an authorized agent needs to see an app.</string>
<key>NSMicrophoneUsageDescription</key><string>Fox uses the microphone for dictation.</string>
<key>NSSpeechRecognitionUsageDescription</key><string>Fox uses on-device speech recognition to turn dictation into draft chat text.</string>
<key>NSHighResolutionCapable</key><true/>
<key>NSPrincipalClass</key><string>NSApplication</string>
<key>NSLocalNetworkUsageDescription</key><string>Fox connects to the computers you choose on your local network.</string>
<key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/><key>NSExceptionDomains</key><dict><key>100.64.0.0/10</key><dict><key>NSExceptionAllowsInsecureHTTPLoads</key><true/></dict></dict></dict>
</dict></plist>
PLIST
if [[ -n ${T3CODE_CLERK_PUBLISHABLE_KEY:-} && -n ${T3CODE_CLERK_CLI_OAUTH_CLIENT_ID:-} && -n ${T3CODE_RELAY_URL:-} ]]; then
  plutil -insert FoxConnectPublishableKey -string "$T3CODE_CLERK_PUBLISHABLE_KEY" "$contents/Info.plist"
  plutil -insert FoxConnectOAuthClientID -string "$T3CODE_CLERK_CLI_OAUTH_CLIENT_ID" "$contents/Info.plist"
  plutil -insert FoxConnectRelayURL -string "$T3CODE_RELAY_URL" "$contents/Info.plist"
fi
if [[ -n $release_version ]]; then
  plutil -insert FoxReleaseVersion -string "$release_version" "$contents/Info.plist"
  mkdir -p "$contents/Resources/engine"
  "$repo/scripts/node_modules/.bin/esbuild" "$scripts/import-desktop.ts" --bundle --platform=node \
    --format=esm --target=node26 --outfile="$contents/Resources/engine/import-desktop.mjs"
  framework="$contents/Frameworks/Squirrel.framework"
  mkdir -p "$framework/Versions/A/Resources"
  clang_flags=(-arch arm64 -mmacosx-version-min=14.0 -Os)
  xcrun clang "${clang_flags[@]}" -framework CoreServices "$scripts/open-after-update.c" \
    -o "$framework/Versions/A/Resources/ShipIt"
  xcrun clang "${clang_flags[@]}" -dynamiclib -x c /dev/null -o "$framework/Versions/A/Squirrel" \
    -install_name @rpath/Squirrel.framework/Squirrel
  cat >"$framework/Versions/A/Resources/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>Squirrel</string>
<key>CFBundleIdentifier</key><string>com.foxapp.desktop.open-after-update</string>
<key>CFBundlePackageType</key><string>FMWK</string>
<key>CFBundleShortVersionString</key><string>$version</string>
<key>CFBundleVersion</key><string>$version</string>
</dict></plist>
PLIST
  ln -s A "$framework/Versions/Current"
  ln -s Versions/Current/Resources "$framework/Resources"
  ln -s Versions/Current/Squirrel "$framework/Squirrel"
fi
if [[ -n $build_version && -z $release_version ]]; then
  plutil -insert FoxBuildVersion -string "$build_version" "$contents/Info.plist"
fi
# A test app keeps its data in this folder, however it is opened.
if [[ -n ${FOX_MAC_TEST_HOME:-} ]]; then
  python3 "$scripts/test-home.py" "$staging/Fox.app" "$FOX_MAC_TEST_HOME"
fi
plutil -lint "$contents/Info.plist"
(
  cd "$repo"
  if [[ -n $build_version ]]; then export APP_VERSION=$build_version; fi
  FOX_MAC_WEB=1 node_modules/.bin/vp run --filter t3 build
)
bash "$scripts/stage-engine.sh" "$contents/Resources" "${FOX_ENGINE_BUILD_DIR:-$PWD/.build/engine-helpers}"
"$scripts/sign.sh" "$staging/Fox.app"
python3 "$scripts/check-permissions.py" "$staging/Fox.app" "$scripts/entitlements.plist"
python3 - "$staging/Fox.app" "$bundle" <<'PYTHON'
from pathlib import Path
import sys

staged, target = map(Path, sys.argv[1:])
old = staged.parent / "previous.app"
if target.is_symlink():
    raise SystemExit("Refusing to replace a symlinked app bundle")
if target.exists():
    target.rename(old)
try:
    staged.rename(target)
except OSError:
    if old.exists():
        old.rename(target)
    raise
PYTHON
echo "$bundle"
