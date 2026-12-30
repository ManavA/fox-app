#!/bin/bash
# Headless proof. Only the launcher stops the qualified child processes it started.
set -euo pipefail
repo=$(cd "$(dirname "$0")/../.." && pwd)
app=${1:-"$repo/apps/mac/.build/release/Fox.app"}
home=$(mktemp -d "${TMPDIR:-/private/tmp}/fox-engine-test.XXXXXX")
home=$(cd "$home" && pwd -P)
mkdir -p "$home/profile/userdata" "$home/project" "$home/bin" "$home/tmp"
cat >"$home/fake-agent.mjs" <<'JS'
import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
writeFileSync(process.env.HOME + "/fake-agent.pid", String(process.pid), { mode: 0o600 });
const send = (frame) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...frame }) + "\n");
for await (const line of createInterface({ input: process.stdin })) {
  const { method, id, params } = JSON.parse(line);
  if (id === undefined) continue;
  let result = {};
  if (method === "initialize") {
    result = { protocolVersion: 1, authMethods: [], agentInfo: { name: "engine-fake", version: "1" } };
  } else if (method === "session/new") {
    result = {
      sessionId: randomUUID(),
      models: { currentModelId: "echo", availableModels: [{ modelId: "echo", name: "Echo" }] },
    };
  } else if (method === "session/prompt") {
    send({
      method: "session/update",
      params: { sessionId: params.sessionId, update: {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "Packaged Fox received the fake agent’s reply." },
      } },
    });
    result = { stopReason: "end_turn" };
  }
  send({ id, result });
}
JS
python3 - "$home" "$app" <<'PY'
import json
import sys
from pathlib import Path
home, app = (Path(value).resolve() for value in sys.argv[1:])
settings = {"providerInstances": {"engineFake": {
    "driver": "acpRegistry", "displayName": "Fake agent", "config": {
        "source": "local", "commandPath": str(app / "Contents/Resources/engine/bin/node"),
        "commandArgs": [str(home / "fake-agent.mjs")],
    },
}}}
(home / "profile/userdata/settings.json").write_text(json.dumps(settings))
PY
env -i HOME="$home" TMPDIR="$home/tmp" SHELL=/bin/sh PATH=/usr/bin:/bin:/usr/sbin:/sbin \
  T3CODE_HOME="$home/profile" FOXDB_HOME="$home/foxdb" FOX_ENGINE_PROJECT="$home/project" \
  FOX_ENGINE_TEST=1 T3CODE_NO_BROWSER=1 T3CODE_TELEMETRY_ENABLED=false DO_NOT_TRACK=1 \
  "$app/Contents/MacOS/FoxMac" --check-engine
du -sk "$app"
printf 'Disposable proof data: %s\n' "$home"
