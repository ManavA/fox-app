#!/bin/bash
set -euo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd)
pin=$(cat "$root/native/libghostty-vt/VERSION")
arch=${FOX_VT_ARCH:-aarch64}
case "$arch" in aarch64|x86_64) ;; *) exit 2 ;; esac
tools=${FOX_TOOLS:-"$root/../tools"}
mkdir -p "$tools"
cd "$tools"
zig="$PWD/zig-aarch64-macos-0.17.0/zig"
test -f zig.tar.xz || curl -fSL https://ziglang.org/download/0.17.0/zig-aarch64-macos-0.17.0.tar.xz -o zig.tar.xz
# ziglang.org/download/index.json, 0.17.0 aarch64-macos
echo 'b607e9b9234790a008116ae5bdb71c6243b84b9fb42a53a9e70fde41c06c536a  zig.tar.xz' | shasum -a 256 -c -
test -x "$zig" || tar xf zig.tar.xz
test -f "$pin.tar.gz" || curl -fSL "https://github.com/ghostty-org/ghostty/archive/$pin.tar.gz" -o "$pin.tar.gz"
tar xzf "$pin.tar.gz"
export ZIG_GLOBAL_CACHE_DIR="$PWD/cache"
cd "ghostty-$pin"
diff -qr include/ghostty/vt "$root/native/libghostty-vt/include/ghostty/vt"
# Avoid upstream's network dependency graph. Use the web build as the
# Unicode data provider. Scalar VT with system libz for Kitty images.
node "$root/scripts/fox-mac/unicode.mjs"
sed -i "" "s/setEvalBranchQuota(20_000)/setEvalBranchQuota(200_000)/" src/unicode/grapheme.zig
cat > options.zig <<ZIG
pub const artifact: enum { ghostty, lib } = .lib;
pub const c_abi = true;
pub const oniguruma = false;
pub const simd = false;
pub const slow_runtime_safety = false;
pub const tmux_control_mode = false;
pub const kitty_graphics = true;
pub const version_string: []const u8 = "1.1.0+$pin";
pub const version_major = 1;
pub const version_minor = 1;
pub const version_patch = 0;
pub const version_pre: ?[]const u8 = null;
pub const version_build: ?[]const u8 = "$pin";
ZIG
sed -nE 's/^        ([a-z_]+): bool = true,/pub const \1 = true;/p' src/terminal/build_options.zig | grep -v kitty_graphics >> options.zig
if [[ ${FOX_VT_DIRECT_ONLY:-0} == 1 ]]; then
  # A server terminal may supply inline images, never paths or shared memory on this Mac.
  sed -E -i "" 's/= impl\.((dir|file)[A-Za-z]+),/= Io.failing.vtable.\1,/' src/lib/TinyIo.zig
  # Use the library's portable wait path instead of private Darwin ulock calls.
  sed -i "" '/^pub fn futexWaitInner/,$s/\.maccatalyst, \.macos, \.tvos/.maccatalyst, .tvos/' src/lib/tinyio/posix.zig
  file=src/terminal/kitty/graphics_image.zig
  grep -q 'Verify our capabilities and limits allow this' "$file"
  sed -i "" 's|// Verify our capabilities and limits allow this.*|if (comptime true) return error.UnsupportedMedium;|' "$file"
fi
"$zig" build-lib -O ReleaseFast -target "$arch-macos.14.0" -lc -fstrip -fcompiler-rt \
  --dep terminal_options --dep build_options=terminal_options --dep uucode --dep wuffs \
  -Mroot=src/lib_vt.zig -Mterminal_options=options.zig -Muucode=unicode.zig -Mwuffs="$root/scripts/fox-mac/pixels.zig" -femit-bin=libghostty-vt.a
out=${FOX_VT_OUT:-"$root/apps/mac/Vendor/Ghostty"}
mkdir -p "$out"
cp LICENSE libghostty-vt.a "$out"
