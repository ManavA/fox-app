#!/usr/bin/env bash
set -euo pipefail

cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
pnpm --filter @t3tools/web build:link
cp -- _headers ../../apps/web/dist-link/_headers
