#!/bin/bash
# Signs a copy of Fox.app, has Apple notarize it and makes the DMG people download
# and the ZIP that an installed Fox updates from. Runs on a Mac. The JSON beside them records
# the version, sizes and hashes that update-files.ts compares after the copy.
#
#   release-mac.sh --identity "Developer ID Application" <Fox.app> <output folder>
#   release-mac.sh --identity <any certificate> --test <Fox.app> <output folder>
#
# The certificate must be in the keychain. For Apple's check, set these for an App Store Connect key:
#   FOX_NOTARY_KEY (path of the .p8 file), FOX_NOTARY_KEY_ID, FOX_NOTARY_ISSUER
# --test skips that check and marks the file name, because other Macs refuse that DMG.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
die() { echo "$*" >&2; exit 1; }

identity='' test=''
release_check=${FOX_RELEASE_CHECK:-$here/../fox-release-check.sh}
while [[ ${1:-} == --* ]]; do
  case $1 in
    --identity) identity=${2:?}; shift 2 ;;
    --test) test=1; shift ;;
    *) die "Unknown option $1" ;;
  esac
done
[[ $# == 2 && -n $identity ]] || die "$(sed -n '5,8s/^# *//p' "$0")"
source=$1
[[ -d $source/Contents ]] || die "$source is not an app."
! plutil -extract LSEnvironment xml1 -o /dev/null "$source/Contents/Info.plist" >/dev/null 2>&1 ||
  die "This is a test app: its Info.plist has LSEnvironment."
python3 "$here/check-permissions.py" "$source" "$here/entitlements.plist"

if [[ -z $test ]]; then
  [[ -x $release_check ]] || die "Set FOX_RELEASE_CHECK to scripts/fox-release-check.sh in the Fox checkout."
  "$release_check" --app "$source"
  : "${FOX_NOTARY_KEY:?}" "${FOX_NOTARY_KEY_ID:?}" "${FOX_NOTARY_ISSUER:?}"
  [[ -r $FOX_NOTARY_KEY ]] || die "FOX_NOTARY_KEY names no readable file."
fi
found=$(security find-identity -v -p codesigning | grep -F -- "$identity" | head -1 || true)
[[ -n $found ]] || die "This certificate is not in the keychain."
if [[ -z $test && $found != *'"Developer ID Application: '* ]]; then
  die "Other Macs accept only a Developer ID Application certificate. Use --test for any other."
fi

# Two certificates can have the same name, so sign with the hash of the one found.
identity=$(awk '{print $2}' <<<"$found")

mkdir -p "$2"
out=$(cd "$2" && pwd)
version=$(plutil -extract FoxReleaseVersion raw "$source/Contents/Info.plist") ||
  die "Fox.app is missing its release version."
executable=$(plutil -extract CFBundleExecutable raw "$source/Contents/Info.plist")
icon=$(plutil -extract CFBundleIconFile raw "$source/Contents/Info.plist")
[[ -f $source/Contents/Resources/$icon ]] || die "Fox.app is missing its icon."
arch=$(lipo -archs "$source/Contents/MacOS/$executable")
[[ $arch == arm64 ]] || die "Fox.app must be built for Apple silicon."
name=Fox-$version-$arch${test:+-TEST-DO-NOT-PUBLISH}
for kind in dmg zip json; do
  [[ ! -e $out/$name.$kind ]] || die "$out/$name.$kind already exists."
done
work=$(mktemp -d "$out/.release.XXXXXX")
trap 'rm -rf "$work"' EXIT
app=$work/Fox.app

echo "Signing"
ditto "$source" "$app"
"$here/sign.sh" "$app" "$identity" --hardened
while IFS= read -r -d '' file; do
  [[ $(file -b "$file") == *Mach-O* ]] || continue
  signature=$(codesign -dvv "$file" 2>&1)
  [[ $signature == *'(runtime)'* && $signature == *Timestamp=* ]] ||
    die "Not signed for notarization: ${file#"$work"/}"
done < <(find "$app/Contents" -type f -print0)

# `notarytool submit --wait` can end without an error for a refused file.
apple() {
  local command=$1
  shift
  xcrun notarytool "$command" "$@" \
    --key "$FOX_NOTARY_KEY" --key-id "$FOX_NOTARY_KEY_ID" --issuer "$FOX_NOTARY_ISSUER"
}
notarize() {
  apple submit "$1" --wait --output-format json >"$work/answer.json"
  [[ $(plutil -extract status raw "$work/answer.json") == Accepted ]] && return
  apple log "$(plutil -extract id raw "$work/answer.json")" >&2 || true
  die "Apple refused $(basename "$1")."
}

if [[ -z $test ]]; then
  # The app gets its own ticket, so a Mac without internet can open it after the copy.
  echo "Waiting for Apple to check the app"
  ditto -c -k --keepParent "$app" "$work/Fox.zip"
  notarize "$work/Fox.zip"
  xcrun stapler staple "$app"
fi

echo "Building the DMG"
# The tool and version that electron-builder uses. It writes the window layout without Finder.
tool=dmgbuild-bundle-arm64-75c8a6c.tar.gz
hash=793404d0c96687e27d5ee40a668d498c92e36a64d6c2906df511031adb33cbeb
if [[ $(uname -m) != arm64 ]]; then
  tool=dmgbuild-bundle-x86_64-75c8a6c.tar.gz
  hash=1664972f9cc2d6e8fce3b63e42cd30078aff602669c5856939c4519921200433
fi
curl -fsSL -o "$work/$tool" \
  "https://github.com/electron-userland/electron-builder-binaries/releases/download/dmg-builder%401.2.5/$tool"
echo "$hash  $work/$tool" | shasum -a 256 -c - >/dev/null || die "$tool is not the expected file."
mkdir "$work/dmgbuild"
tar -xzf "$work/$tool" -C "$work/dmgbuild"
picture=$here/dmg-background.svg
[[ -f $picture ]] || picture=$here/../../apps/desktop/resources/dmg/dmg-background-latest.svg
sips -s format png -z 432 640 "$picture" --out "$work/background.png" >/dev/null
sips -s format png -z 864 1280 "$picture" --out "$work/background@2x.png" >/dev/null
tiffutil -cathidpicheck "$work/background.png" "$work/background@2x.png" -out "$work/background.tiff" 2>/dev/null
cat >"$work/settings.json" <<JSON
{
  "title": "Fox",
  "icon": "$app/Contents/Resources/$icon",
  "background": "$work/background.tiff",
  "window": { "position": { "x": 400, "y": 300 }, "size": { "width": 640, "height": 432 } },
  "icon-size": 120,
  "text-size": 12,
  "filesystem": "HFS+",
  "format": "UDZO",
  "compression-level": 9,
  "contents": [
    { "x": 166, "y": 214, "type": "file", "path": "$app" },
    { "x": 474, "y": 214, "type": "link", "path": "/Applications" }
  ]
}
JSON
dmg=$work/$name.dmg
PYTHONIOENCODING=utf8 "$work/dmgbuild/dmgbuild" -s "$work/settings.json" Fox "$dmg" >"$work/dmgbuild.log" 2>&1 ||
  { cat "$work/dmgbuild.log" >&2; die "The DMG could not be built."; }
codesign --force --timestamp --sign "$identity" "$dmg"

if [[ -z $test ]]; then
  echo "Waiting for Apple to check the DMG"
  notarize "$dmg"
  xcrun stapler staple "$dmg"
  "$release_check" --dmg "$dmg"
else
  codesign --verify --deep --strict "$app"
  codesign --verify --strict "$dmg"
fi
hdiutil verify -quiet "$dmg"
# Packed after the ticket is attached, from the same signed app as the DMG.
ditto -c -k --sequesterRsrc --keepParent "$app" "$work/$name.zip"
ditto -x -k "$work/$name.zip" "$work/unpacked"
codesign --verify --deep --strict "$work/unpacked/Fox.app"
if [[ -z $test ]]; then
  xcrun stapler validate "$work/unpacked/Fox.app"
  spctl --assess --type execute "$work/unpacked/Fox.app"
fi
"$here/describe-release.sh" "$version" "$dmg" "$work/$name.zip" >"$work/$name.json"
mv "$dmg" "$work/$name.zip" "$work/$name.json" "$out/"
(cd "$out" && shasum -a 256 "$name.dmg" "$name.zip")
