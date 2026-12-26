#!/usr/bin/env bash
# Builds Fox.app for Apple silicon on Linux and leaves it unsigned on a Mac that has only Xcode.
# usage: FOX_MAC_HOST=<ssh host> FOX_MAC_DIR=<folder on it> \
#   scripts/fox-mac/build.sh --foxdb-dir <folder with the arm64 macOS foxdb> [build-desktop-artifact options]
# Sign it there with sign.sh, which this copies next to the app.
set -euo pipefail
: "${FOX_MAC_HOST:?ssh host of the Mac}" "${FOX_MAC_DIR:?absolute folder on the Mac}"
export FOX_MAC_HOST FOX_MAC_DIR
here=$(cd "$(dirname "$0")" && pwd)
cd "$here/../.."
target=aarch64-apple-darwin
ssh=(ssh -o BatchMode=yes "$FOX_MAC_HOST")

# Every Rust helper a Mac build packages; a missing one is not part of this checkout.
for helper in resource-monitor computer-control; do
  [[ -f native/$helper/Cargo.toml ]] || continue
  env SDKROOT=/dev/null \
    CC_aarch64_apple_darwin="$here/remote-clang.sh" \
    AR_aarch64_apple_darwin=llvm-ar \
    CARGO_TARGET_AARCH64_APPLE_DARWIN_LINKER="$here/remote-clang.sh" \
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

"${ssh[@]}" "rm -rf '$FOX_MAC_DIR/Fox.app' '$FOX_MAC_DIR/apple-speech'"
tar -C release/fox-mac/mac-arm64 -cf - Fox.app | "${ssh[@]}" "tar -xf - -C '$FOX_MAC_DIR'"
scp -qB "$here/sign.sh" "$FOX_MAC_HOST:$FOX_MAC_DIR/"
