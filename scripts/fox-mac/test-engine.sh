#!/bin/bash
# Headless proof. Only the launcher stops the qualified child processes it started.
set -euo pipefail
repo=$(cd "$(dirname "$0")/../.." && pwd)
app=${1:-"$repo/apps/mac/.build/release/Fox.app"}
home=$(mktemp -d "${TMPDIR:-/private/tmp}/fox-engine-test.XXXXXX")
home=$(cd "$home" && pwd -P)
mkdir -p "$home/profile/userdata" "$home/project" "$home/bin" "$home/tmp"
engine="$app/Contents/Resources/engine"
env -i HOME="$home" TMPDIR="$home/tmp" PATH="$engine/bin:/usr/bin:/bin" \
  "$engine/bin/npm" --version
env -i HOME="$home" TMPDIR="$home/tmp" PATH=/usr/bin:/bin \
  "$engine/bin/node" --experimental-import-meta-resolve --input-type=module - "$engine" <<'JS'
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { existsSync, readdirSync } from "node:fs";
const engine = process.argv[2];
const entry = pathToFileURL(join(engine, "server/bin.mjs"));
const runtime = createRequire(entry);
for (const name of [
  "@cursor/sdk", "@ff-labs/fff-node", "ffi-rs", "koffi", "node-pty", "onnxruntime-node",
  "playwright-core", "speech-rule-engine",
]) {
  runtime(name);
}
await import(import.meta.resolve("transcribe-cpp", entry));
if (!existsSync(join(engine, "server/client/index.html")) ||
    readdirSync(join(engine, "server/client/assets")).length === 0) {
  throw new Error("Packaged web client is missing");
}
console.log("Verified packaged npm, native modules, provider SDK and web assets.");
JS
cat >"$home/bin/gh" <<'SH'
#!/bin/sh
case "${1:-}" in
  --version) printf 'gh version 2.90.0 (fixture)\n' ;;
  *) exit 1 ;;
esac
SH
chmod 700 "$home/bin/gh"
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
env -i HOME="$home" TMPDIR="$home/tmp" SHELL=/bin/sh PATH="$home/bin:/usr/bin:/bin:/usr/sbin:/sbin" \
  T3CODE_HOME="$home/profile" FOXDB_HOME="$home/foxdb" FOX_ENGINE_PROJECT="$home/project" \
  FOX_ENGINE_TEST=1 T3CODE_NO_BROWSER=1 T3CODE_TELEMETRY_ENABLED=false DO_NOT_TRACK=1 \
  "$app/Contents/MacOS/FoxMac" --check-engine
du -sk "$app"
printf 'Disposable proof data: %s\n' "$home"
