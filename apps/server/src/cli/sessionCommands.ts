import { FOX_COMMAND, SESSION_BIN_DIRECTORY, T3_CODE_COMMAND } from "@t3tools/shared/foxCommand";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import { pinPath } from "../process/PinnedPath.ts";
import { resolveInstallLauncher } from "./invocation.ts";

const posixWord = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
const cmdValue = (value: string) => value.replaceAll("%", "%%");

const posixScript = (launcher: string, baseDir: string) =>
  [
    "#!/bin/sh",
    "# Written by Fox for its terminals and agents.",
    `export T3CODE_HOME=${posixWord(baseDir)} T3CODE_CLI_PATH=${posixWord(launcher)}`,
    `exec ${posixWord(launcher)} "$@"`,
    "",
  ].join("\n");

const windowsScript = (launcher: string, baseDir: string) =>
  [
    "@echo off",
    "rem Written by Fox for its terminals and agents.",
    "setlocal DisableDelayedExpansion",
    `set "T3CODE_HOME=${cmdValue(baseDir)}"`,
    `set "T3CODE_CLI_PATH=${cmdValue(launcher)}"`,
    `"${cmdValue(launcher)}" %*`,
    "",
  ].join("\r\n");

/**
 * Terminals and agents started by this server run it as `fox-app` and as `t3`, whichever app owns
 * those names elsewhere on this machine. Does nothing for a server run from source, which has no
 * launcher.
 */
export const installSessionCommands = Effect.fn("sessionCommands.install")(function* (
  stateDir: string,
  baseDir: string,
) {
  const launcher = yield* resolveInstallLauncher;
  if (Option.isNone(launcher)) return;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const windows = (yield* HostProcess.Platform) === "win32";
  const directory = path.join(stateDir, SESSION_BIN_DIRECTORY);
  yield* fs.makeDirectory(directory, { recursive: true });
  const script = windows
    ? windowsScript(launcher.value, baseDir)
    : posixScript(launcher.value, baseDir);
  for (const name of [FOX_COMMAND, T3_CODE_COMMAND]) {
    const file = path.join(directory, windows ? `${name}.cmd` : name);
    const staging = `${file}.new`;
    yield* fs.writeFileString(staging, script);
    yield* fs.chmod(staging, 0o755);
    yield* fs.rename(staging, file);
  }
  pinPath(yield* HostProcess.Environment, directory, windows ? ";" : ":");
});
