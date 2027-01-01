#!/usr/bin/env bash
set -euo pipefail

cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
relay_port=${1:-8787}
page_port=${2:-8788}
if [[ ! "$relay_port" =~ ^[1-9][0-9]{0,4}$ || ! "$page_port" =~ ^[1-9][0-9]{0,4}$ ]] ||
  (( relay_port > 65535 || page_port > 65535 )); then
  printf 'Usage: bash dev.sh [relay-port] [page-port]\n' >&2
  exit 2
fi

local_dir=$(mktemp -d)
trap 'rm -rf -- "$local_dir"' EXIT
mkdir -- "$local_dir/assets" "$local_dir/home"
cp -R -- ../../apps/web/dist-link/. "$local_dir/assets/"
sed "s|wss://relay.foxapp.us|ws://127.0.0.1:$relay_port ws://localhost:$relay_port|" \
  _headers > "$local_dir/assets/_headers"
env -i PATH="$PATH" HOME="$local_dir/home" CI=true WRANGLER_SEND_METRICS=false \
  CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV=false \
  node ../fox-link/node_modules/wrangler/bin/wrangler.js dev --config wrangler.jsonc \
  --assets "$local_dir/assets" --env-file /dev/null --persist-to "$local_dir/state" \
  --local --no-infer-origin-from-routes --ip 127.0.0.1 --port "$page_port"
