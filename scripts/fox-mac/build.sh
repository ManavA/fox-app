#!/usr/bin/env bash
# Builds Fox.app for Apple silicon on Linux and leaves it unsigned on a Mac that has only Xcode.
# usage: FOX_MAC_HOST=<ssh host> FOX_MAC_DIR=<folder on it> \
#   scripts/fox-mac/build.sh --foxdb-dir <folder with the arm64 macOS foxdb> [build-desktop-artifact options]
# This copies sign.sh and release-mac.sh next to it: the first signs it for that Mac, the second
# makes the DMG that people download.
set -euo pipefail
: "${FOX_MAC_HOST:?ssh host of the Mac}" "${FOX_MAC_DIR:?absolute folder on the Mac}"
export FOX_MAC_HOST FOX_MAC_DIR
here=$(cd "$(dirname "$0")" && pwd)
cd "$here/../.."
target=aarch64-apple-darwin
ssh=(ssh -o BatchMode=yes "$FOX_MAC_HOST")

# Every Rust helper a Mac build packages; a missing one is not part of this checkout.
# Rust writes source paths into programs, so the builder's home folder is replaced.
for helper in resource-monitor computer-control terminal-host; do
  [[ -f native/$helper/Cargo.toml ]] || continue
  env SDKROOT=/dev/null \
    CC_aarch64_apple_darwin="$here/remote-clang.sh" \
    AR_aarch64_apple_darwin=llvm-ar \
    CARGO_TARGET_AARCH64_APPLE_DARWIN_LINKER="$here/remote-clang.sh" \
    CARGO_TARGET_AARCH64_APPLE_DARWIN_RUSTFLAGS="--remap-path-prefix=$HOME=/build" \
    cargo build --locked --release --target "$target" --manifest-path "native/$helper/Cargo.toml"
done

speech=native/apple-speech/build/arm64/t3-apple-speech
"${ssh[@]}" "mkdir -p '$FOX_MAC_DIR/apple-speech'"
scp -qB native/apple-speech/*.swift "$FOX_MAC_HOST:$FOX_MAC_DIR/apple-speech/"
"${ssh[@]}" "cd '$FOX_MAC_DIR/apple-speech' && xcrun swiftc -O -swift-version 5 -parse-as-library \
  -target arm64-apple-macos26.0 AppleSpeech.swift AppleSpeechEngine.swift -o t3-apple-speech"
mkdir -p "$(dirname "$speech")"
scp -qB "$FOX_MAC_HOST:$FOX_MAC_DIR/apple-speech/t3-apple-speech" "$speech"

T3CODE_DESKTOP_REUSE_RESOURCE_MONITOR=true node scripts/build-desktop-artifact.ts \
  --platform mac --target dir --arch arm64 --fox --output-dir release/fox-mac "$@"

# A library bundled in the wrong form leaves a require of a file that is not there, and Fox cannot start.
(cd apps/desktop/dist-electron && { grep -ohE 'require\("\./[^"]+"\)' main.cjs || true; } | sort -u | cut -d'"' -f2 |
  while read -r file; do [[ -f $file ]] || { echo "main.cjs needs a missing file: $file" >&2; exit 1; }; done)

# A build that updates from a local test server never passes the release check.
if [[ " $* " == *" --mock-updates "* ]]; then
  echo "Built for a local update server. Sign it with release-mac.sh --test and do not publish it."
else
  scripts/fox-release-check.sh --app release/fox-mac/mac-arm64/Fox.app
fi

"${ssh[@]}" "rm -rf '$FOX_MAC_DIR/Fox.app' '$FOX_MAC_DIR/apple-speech'"
tar -C release/fox-mac/mac-arm64 -cf - Fox.app | "${ssh[@]}" "tar -xf - -C '$FOX_MAC_DIR'"
scp -qB "$here/sign.sh" "$here/decision_runner.py" "$here/release-mac.sh" "$here/describe-release.sh" "$here/check-permissions.py" "$here/entitlements.plist" "$FOX_MAC_HOST:$FOX_MAC_DIR/"
scp -qB apps/desktop/resources/dmg/dmg-background-latest.svg "$FOX_MAC_HOST:$FOX_MAC_DIR/dmg-background.svg"
