#!/bin/bash
# Run two invocations of the packaged executable against one disposable host.
set -euo pipefail
repo=$(cd "$(dirname "$0")/../.." && pwd)
app="$repo/apps/mac/.build/release/Fox.app"
if [[ $# -gt 0 ]]; then app=$1; fi
home=$(mktemp -d /private/tmp/fox-workspace-test.XXXXXX)
home=$(cd "$home" && pwd -P)
mkdir -p "$home/profile/userdata" "$home/project" "$home/tmp" "$home/bin"
git_env=(env -i HOME="$home" PATH=/usr/bin:/bin GIT_CONFIG_NOSYSTEM=1
  GIT_AUTHOR_NAME=Replay GIT_AUTHOR_EMAIL=replay@example.invalid
  GIT_COMMITTER_NAME=Replay GIT_COMMITTER_EMAIL=replay@example.invalid)
"${git_env[@]}" git init --quiet -b sample "$home/project"
"${git_env[@]}" git -C "$home/project" commit --quiet --allow-empty -m "Replay baseline"
cat >"$home/bin/gh" <<'SH'
#!/bin/sh
case "${1:-}" in
  --version) printf 'gh version 2.90.0 (fixture)\n' ;;
  *) exit 1 ;;
esac
SH
cat >"$home/bin/replay-shell" <<'SH'
#!/bin/sh
printf %s "$$" > "$HOME/replay-shell.pid"
exec /bin/sh -i
SH
chmod 700 "$home/bin/gh" "$home/bin/replay-shell"
node="$app/Contents/Resources/engine/bin/node"
env -i HOME="$home" PATH=/usr/bin:/bin "$node" --input-type=module - "$home" "$node" \
  "$repo/apps/server/scripts/dev-replay-agent.ts" <<'JS'
import { writeFileSync } from "node:fs";
const [home, commandPath, replay] = process.argv.slice(2);
const run = 'printf %s "$$" > "$HOME/replay-agent.pid"; exec "$@"';
writeFileSync(home + "/profile/userdata/settings.json", JSON.stringify({
  providerInstances: {
    devReplay: {
      driver: "acpRegistry", displayName: "Replay",
      config: {
        source: "local", commandPath: "/bin/sh",
        commandArgs: ["-c", run, "replay", commandPath, replay],
      },
    },
  },
}));
JS
run() {
  "${git_env[@]}" TMPDIR="$home/tmp" CFFIXED_USER_HOME="$home" SHELL=/bin/sh \
    PATH="$home/bin:/usr/bin:/bin:/usr/sbin:/sbin" T3CODE_HOME="$home/profile" \
    FOXDB_HOME="$home/foxdb" FOX_ENGINE_PROJECT="$home/project" FOX_ENGINE_TEST=1 \
    T3CODE_TERMINAL_SHELL="$home/bin/replay-shell" T3_DEV_REPLAY_MAX_DELAY_MS=30 \
    T3CODE_NO_BROWSER=1 T3CODE_TELEMETRY_ENABLED=false DO_NOT_TRACK=1 \
    "$app/Contents/MacOS/FoxMac" "$1"
}
printf 'Disposable workspace: %s\n' "$home"
run --check-replay-start
run --check-replay-reopen
