#!/usr/bin/env bash
# Run on the target platform. Package only the two executables, license and skill.
set -euo pipefail

if [[ $# != 2 ]]; then
  printf 'Usage: %s <foxdb source> <output folder>\n' "$0" >&2
  exit 1
fi

source_dir=$(cd "$1" && pwd -P)
mkdir -p "$2"
out=$(cd "$2" && pwd -P)
cd "$source_dir"
target_dir=${CARGO_TARGET_DIR:-target}

# Rust embeds source file names in release binaries, including Cargo registry paths.
flags=${CARGO_ENCODED_RUSTFLAGS:-}
if [[ -z $flags && -n ${RUSTFLAGS:-} ]]; then
  read -r -a rust_flags <<<"$RUSTFLAGS"
  flags=$(IFS=$'\x1f'; printf '%s' "${rust_flags[*]}")
fi
for mapping in "$HOME=/build/home" "${CARGO_HOME:-$HOME/.cargo}=/build/cargo" "$source_dir=/build/foxdb"; do
  flags="${flags:+$flags$'\x1f'}--remap-path-prefix=$mapping"
done

CARGO_ENCODED_RUSTFLAGS=$flags cargo build --locked --release --target-dir "$target_dir" --bin fox --bin foxd
install -m 755 "$target_dir/release/fox" "$target_dir/release/foxd" "$out/"
cp "$source_dir/LICENSE" "$out/"
cp -R "$source_dir/skill" "$out/"
