import { FOX_COMMAND, SESSION_BIN_DIRECTORY, T3_CODE_COMMAND } from "@t3tools/shared/foxCommand";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import { pinPath } from "../process/PinnedPath.ts";
import { resolveInstallLauncher } from "./invocation.ts";

const posixScript = (launcher: string) =>
  `#!/bin/sh\n# Written by Fox for its own terminals and agents.\nexec '${launcher.replaceAll("'", "'\\''")}' "$@"\n`;

const windowsScript = (launcher: string) =>
  `@echo off\r\nrem Written by Fox for its own terminals and agents.\r\n"${launcher.replaceAll("%", "%%")}" %*\r\n`;

/**
 * Terminals and agents started by this server run it as `fox-app` and as `t3`, whichever app owns
 * those names elsewhere on this machine. Does nothing for a server run from source, which has no
 * launcher.
 */
export const installSessionCommands = Effect.fn("sessionCommands.install")(function* (
  stateDir: string,
) {
  const launcher = yield* resolveInstallLauncher;
  if (Option.isNone(launcher)) return;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const windows = (yield* HostProcess.Platform) === "win32";
  const directory = path.join(stateDir, SESSION_BIN_DIRECTORY);
  yield* fs.makeDirectory(directory, { recursive: true });
  const script = windows ? windowsScript(launcher.value) : posixScript(launcher.value);
  for (const name of [FOX_COMMAND, T3_CODE_COMMAND]) {
    const file = path.join(directory, windows ? `${name}.cmd` : name);
    const staging = `${file}.new`;
    yield* fs.writeFileString(staging, script);
    yield* fs.chmod(staging, 0o755);
    yield* fs.rename(staging, file);
  }
  pinPath(yield* HostProcess.Environment, directory, windows ? ";" : ":");
});
