#!/usr/bin/env bash
set -euo pipefail

module_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
version=1.1.0
revision=58deb5fb92503433c9da25047f9e7932b0ef1a2c
sha256=b5f38b438b152a9814ecb17b97b8303e61a56533613034f4486af4395def236a
[[ "$(cat "${module_dir}/../../../../native/libghostty-vt/VERSION")" == "$revision" ]]

scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT
curl -fsSL "https://release.files.ghostty.org/libghostty-vt/${version}/ghostty-vt-${version}.xcframework.zip" -o "${scratch}/ghostty.zip"
printf '%s  %s\n' "$sha256" "${scratch}/ghostty.zip" | shasum -a 256 -c
unzip -q "${scratch}/ghostty.zip" 'ghostty-vt.xcframework/*' -d "$scratch"
framework="${scratch}/ghostty-vt.xcframework"
rm -r "${framework}/macos-arm64_x86_64"
/usr/libexec/PlistBuddy -c 'Delete :AvailableLibraries:0' "${framework}/Info.plist"
mkdir -p "${module_dir}/Vendor/libghostty-vt"
rsync -a --delete "${framework}/" "${module_dir}/Vendor/libghostty-vt/ghostty-vt.xcframework/"
