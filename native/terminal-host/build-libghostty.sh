#!/usr/bin/env bash
# Builds the static libghostty-vt that the `screen` feature links, from the revision in
# native/libghostty-vt/VERSION. Prints the directory for GHOSTTY_VT_LIB_DIR.
# usage: build-libghostty.sh [x86_64-linux-gnu|aarch64-macos]
set -euo pipefail

crate="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
revision="$(tr -d '[:space:]' < "$crate/../libghostty-vt/VERSION")"
zig_version=0.17.0
cache="${XDG_CACHE_HOME:-$HOME/.cache}/t3code"
source="${GHOSTTY_SOURCE_DIR:-$cache/ghostty-${revision:0:8}}"

case "$(uname -s)-$(uname -m)" in
  Linux-x86_64) host=x86_64-linux target=x86_64-linux-gnu ;;
  Darwin-arm64) host=aarch64-macos target=aarch64-macos ;;
  *) echo "unsupported machine: $(uname -sm)" >&2; exit 1 ;;
esac
target="${1:-$target}"

zig="${GHOSTTY_ZIG:-$cache/zig-$zig_version/zig}"
if [[ ! -x "$zig" ]]; then
  mkdir -p "$(dirname "$zig")"
  curl -fsSL "https://ziglang.org/download/$zig_version/zig-$host-$zig_version.tar.xz" \
    | tar -xJ --strip-components=1 -C "$(dirname "$zig")"
fi

if [[ ! -e "$source/.git" ]]; then
  git init -q "$source"
  git -C "$source" remote add origin https://github.com/ghostty-org/ghostty.git
fi
if [[ "$(git -C "$source" rev-parse -q --verify HEAD || true)" != "$revision" ]]; then
  git -C "$source" fetch -q --depth=1 origin "$revision"
  git -C "$source" checkout -q --detach "$revision"
fi

out="$crate/target/libghostty/$target"
# The CPU is fixed so that the archive does not depend on the machine that builds it.
cpu=baseline
[[ "$target" == *macos* ]] && cpu=apple_m1
# simd=true also links libc. Without it the archive brings its own calloc and free, which replace
# the program's with stubs that return nothing.
(
  cd "$source"
  "$zig" build -Demit-lib-vt -Dtarget="$target" -Dcpu="$cpu" -Doptimize=ReleaseFast \
    -Dstrip=true -Dsimd=true -Dvt-features=-search,-color -p "$out" >&2
)
echo "$out/lib"
