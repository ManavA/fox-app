#!/bin/bash
set -euo pipefail
repo=$(cd "$(dirname "$0")/../.." && pwd)
resources=$1
tools=$2
cd "$repo"

runtime=${FOX_NODE_DIST:-$(node -p 'require("node:path").dirname(require("node:path").dirname(require("node:fs").realpathSync(process.execPath)))')}
version=$(node -p 'require("./package.json").engines.node')
[[ "$("$runtime/bin/node" -p 'process.version + " " + process.arch')" == "v$version arm64" ]] ||
  { echo "FOX_NODE_DIST must contain Node $version for macOS arm64." >&2; exit 1; }
foxdb=${T3CODE_DESKTOP_FOXDB_DIR:-}
for required in fox foxd LICENSE skill/SKILL.md; do
  if [[ -z "$foxdb" || ! -f "$foxdb/$required" ]]; then
    echo "Point T3CODE_DESKTOP_FOXDB_DIR at the output of scripts/fox-mac/build-foxdb.sh." >&2
    exit 1
  fi
done

mkdir -p "$resources"/engine/{bin,cli,lib/node_modules} "$resources"/foxdb/skill "$tools"
install -m755 "$runtime/bin/node" "$resources/engine/bin/node"
xcrun clang -arch arm64 -mmacosx-version-min=14.0 -O2 -Wall -Wextra "$repo/scripts/fox-mac/engine-cli.c" -o "$resources/engine/cli/fox-app"
# Keep exported N-API symbols for bundled addons.
xcrun strip -x "$resources/engine/bin/node"
cp "$runtime/LICENSE" "$resources/engine/Node-LICENSE"
# Existing agent setup commands can use npm and npx even on Macs without a Node installation.
[[ -f "$runtime/lib/node_modules/npm/bin/npm-cli.js" ]]
node scripts/fox-mac/stage-engine.ts "$resources/engine" "$runtime/lib/node_modules/npm"
ln -s ../lib/node_modules/npm/bin/npm-cli.js "$resources/engine/bin/npm"
ln -s ../lib/node_modules/npm/bin/npx-cli.js "$resources/engine/bin/npx"

for helper in terminal-host resource-monitor computer-control; do
  binary="t3-$helper"
  [[ "$helper" != terminal-host ]] || binary=fox-terminal-host
  target="$tools/$helper"
  cargo build --locked --release --manifest-path "native/$helper/Cargo.toml" --target-dir "$target"
  mkdir -p "$resources/$helper"
  install -m755 "$target/release/$binary" "$resources/$helper/$binary"
  xcrun strip -x "$resources/$helper/$binary"
done
for name in fox foxd; do
  [[ $(file -b "$foxdb/$name") == *"Mach-O 64-bit executable arm64"* ]]
  install -m755 "$foxdb/$name" "$resources/foxdb/$name"
  xcrun strip -x "$resources/foxdb/$name"
done
cp "$foxdb/LICENSE" "$resources/foxdb/"
cp "$foxdb/skill/SKILL.md" "$resources/foxdb/skill/"
