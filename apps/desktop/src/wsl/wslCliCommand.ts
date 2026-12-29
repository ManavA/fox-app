import { FOX_COMMAND } from "@t3tools/shared/foxCommand";
import { FOX_HOME_DIRECTORY } from "@t3tools/shared/foxHome";
import { MARKER } from "../app/DesktopCliShim.ts";
import { EXPAND_T3_HOME_LINE, WSL_RUNTIME_CURRENT_LINK } from "./DesktopWslEnvironment.ts";

export type WslCliCommandAction = "state" | "install" | "uninstall" | "rename";

export interface WslCliCommandReport {
  readonly distro: string | null;
  readonly installedPath: string | null;
  readonly onPath: boolean;
  readonly shadowedBy: string | null;
  readonly error: string | null;
}

const PATH_MARKER = "__T3CODE_LOGIN_PATH__";

const shellQuote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

// The runtime folder changes with every app version, so the command follows the link the backend
// moves at each start. It reads the same home the backend does: the login shell's T3CODE_HOME, else ~/.fox.
const LAUNCHER = [
  "#!/bin/sh",
  `# ${MARKER} ${FOX_COMMAND} CLI.`,
  // Lets the CLI name this launcher, not the versioned runtime, in the commands it suggests.
  'export T3CODE_CLI_PATH="$0"',
  EXPAND_T3_HOME_LINE,
  // Exec the resolved folder: pruning keeps a runtime only while a process names its real path.
  `runtime_dir=$(cd -P "\${T3CODE_HOME:-$HOME/${FOX_HOME_DIRECTORY}}/wsl-runtime/${WSL_RUNTIME_CURRENT_LINK}" 2>/dev/null && pwd -P)`,
  'runtime="$runtime_dir/t3"',
  'if [ -z "$runtime_dir" ] || [ ! -x "$runtime" ]; then',
  '  echo "Fox has not started its server in WSL yet. Open the app once to set up this command." >&2',
  "  exit 127",
  "fi",
  'exec "$runtime" "$@"',
  "",
].join("\n");

/** Runs inside the distro with `sh -s`; prints `field:value` lines for parseWslCliCommandReport. */
export const buildWslCliCommandScript = (action: WslCliCommandAction) =>
  [
    "set -u",
    `marker=${shellQuote(MARKER)}`,
    'local_bin="$HOME/.local/bin"',
    'home_bin="$HOME/bin"',
    // wsl.exe --exec skips the profile, and a new terminal runs it, so ask the login shell for PATH.
    // Its output goes to a file: a profile that leaves a child running would hold a pipe open.
    // PATH is the line after a marker, so a profile that prints a banner cannot take its place.
    "login_path() {",
    '  shell=$(getent passwd "$(id -un)" 2>/dev/null | cut -d: -f7)',
    '  [ -x "${shell:-}" ] || shell=/bin/sh',
    "  out=$(mktemp) || return 0",
    "  if command -v timeout >/dev/null 2>&1; then",
    `    timeout -k 1 10 "$shell" -lc 'echo ${PATH_MARKER}; printenv PATH' </dev/null >"$out" 2>/dev/null`,
    "  else",
    `    "$shell" -lc 'echo ${PATH_MARKER}; printenv PATH' </dev/null >"$out" 2>/dev/null`,
    "  fi",
    `  awk 'found { print; exit } $0 == "${PATH_MARKER}" { found = 1 }' "$out"`,
    '  rm -f "$out"',
    "}",
    "is_ours() {",
    '  [ -f "$1" ] && [ ! -L "$1" ] && [ "$(wc -c <"$1")" -le 16384 ] && grep -qF -- "$marker" "$1"',
    "}",
    "installed_at() {",
    '  for candidate in "$local_bin/fox-app" "$home_bin/fox-app"; do',
    '    if is_ours "$candidate"; then printf \'%s\\n\' "$candidate"; return 0; fi',
    "  done",
    "}",
    "on_path() {",
    '  case ":$2:" in *":$1:"*|*":$1/:"*) return 0 ;; esac',
    "  return 1",
    "}",
    "first_named() {",
    "  saved_ifs=$IFS",
    "  IFS=:",
    "  set -f",
    "  for entry in $1; do",
    '    if [ -n "$entry" ] && [ -f "$entry/$2" ] && [ -x "$entry/$2" ]; then',
    "      IFS=$saved_ifs; set +f; printf '%s\\n' \"${entry%/}/$2\"; return 0",
    "    fi",
    "  done",
    "  IFS=$saved_ifs",
    "  set +f",
    "}",
    "report() {",
    "  path=$(login_path)",
    "  installed=$(installed_at)",
    '  first=$(first_named "$path" fox-app)',
    "  printf 'distro:%s\\n' \"${WSL_DISTRO_NAME:-}\"",
    '  [ -z "$installed" ] || printf \'installed:%s\\n\' "$installed"',
    '  if [ -n "$first" ] && [ "$first" -ef "$installed" ]; then',
    "    printf 'onPath:1\\n'",
    '  elif [ -n "$first" ] && ! is_ours "$first"; then',
    "    printf 'shadowedBy:%s\\n' \"$first\"",
    "  fi",
    "}",
    "fail() {",
    "  report",
    "  printf 'error:%s\\n' \"$1\"",
    "  exit 3",
    "}",
    // Earlier versions called the command `t3`; without one there is nothing to rename.
    ...(action === "rename"
      ? ['if ! is_ours "$local_bin/t3" && ! is_ours "$home_bin/t3"; then report; exit 0; fi']
      : []),
    ...(action === "install" || action === "rename"
      ? [
          "path=$(login_path)",
          "target=$(installed_at)",
          'first=$(first_named "$path" fox-app)',
          'if [ -n "$first" ] && [ ! "$first" -ef "$target" ] && ! is_ours "$first"; then',
          '  fail "Another fox-app at $first runs first in a new terminal. Remove it, then install again."',
          "fi",
          // Prefer a folder a new terminal already searches; never replace a command the app did not write.
          'if [ -z "$target" ]; then',
          '  for dir in "$local_bin" "$home_bin"; do',
          '    if on_path "$dir" "$path" && [ ! -e "$dir/fox-app" ] && [ ! -L "$dir/fox-app" ]; then target="$dir/fox-app"; break; fi',
          "  done",
          "fi",
          'if [ -z "$target" ]; then',
          '  for dir in "$local_bin" "$home_bin"; do',
          '    if [ ! -e "$dir/fox-app" ] && [ ! -L "$dir/fox-app" ]; then target="$dir/fox-app"; break; fi',
          "  done",
          "fi",
          '[ -n "$target" ] || fail "Another fox-app command is already in ~/.local/bin and ~/bin."',
          'staging="$target.$$.tmp"',
          'if ! { mkdir -p "${target%/*}" &&',
          `  printf '%s' ${shellQuote(LAUNCHER)} >"$staging" &&`,
          '  chmod 755 "$staging" && mv -f "$staging" "$target"; }; then',
          '  rm -f "$staging"',
          '  fail "Could not write $target."',
          "fi",
          // Gives `t3` up once T3 Code is in the distro and `fox-app` is in place.
          't3_code=$(first_named "$path" t3)',
          'if [ -n "$t3_code" ] && is_ours "$t3_code"; then t3_code=; fi',
          'for candidate in "$local_bin/t3" "$home_bin/t3"; do',
          '  if [ -e "$candidate" ] && ! is_ours "$candidate"; then t3_code=$candidate; fi',
          "done",
          'if [ -n "$t3_code" ] || [ -d "$HOME/.t3/runtime/versions" ] || [ -d "$HOME/.t3/wsl-runtime" ]; then',
          '  for candidate in "$local_bin/t3" "$home_bin/t3"; do',
          '    if is_ours "$candidate"; then rm -f "$candidate"; fi',
          "  done",
          "fi",
        ]
      : action === "uninstall"
        ? [
            'for candidate in "$local_bin/fox-app" "$home_bin/fox-app" "$local_bin/t3" "$home_bin/t3"; do',
            '  if is_ours "$candidate"; then rm -f "$candidate" || fail "Could not remove $candidate."; fi',
            "done",
          ]
        : []),
    "report",
    "",
  ].join("\n");

export const parseWslCliCommandReport = (stdout: string): WslCliCommandReport => {
  const fields = new Map<string, string>();
  for (const line of stdout.split("\n")) {
    const separator = line.indexOf(":");
    if (separator > 0)
      fields.set(line.slice(0, separator), line.slice(separator + 1).replace(/\r$/, ""));
  }
  const field = (name: string) => {
    const value = fields.get(name);
    return value === undefined || value.length === 0 ? null : value;
  };
  return {
    distro: field("distro"),
    installedPath: field("installed"),
    onPath: fields.get("onPath") === "1",
    shadowedBy: field("shadowedBy"),
    error: field("error"),
  };
};
