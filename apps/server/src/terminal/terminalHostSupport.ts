import type { ExecutionEnvironmentCapabilities } from "@t3tools/contracts/environment";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

export const TERMINAL_HOST_BINARY = "fox-terminal-host";

export const terminalHostCandidates = Effect.gen(function* () {
  const path = yield* Path.Path;
  const { FOX_TERMINAL_HOST_PATH } = yield* HostProcess.Environment;
  return [
    ...(FOX_TERMINAL_HOST_PATH ? [FOX_TERMINAL_HOST_PATH] : []),
    // Beside the desktop app's app.asar, which holds this file in apps/server/dist.
    path.resolve(import.meta.dirname, "../../../../terminal-host", TERMINAL_HOST_BINARY),
    path.resolve(
      import.meta.dirname,
      "../../../../native/terminal-host/target/release",
      TERMINAL_HOST_BINARY,
    ),
  ];
});

/** Whether the terminal host can run here. The host checks the same by itself, see its `peer.rs`. */
export const terminalHostSupport = Effect.fn("terminalHostSupport")(function* (options?: {
  readonly candidates: ReadonlyArray<string>;
  readonly status: string;
}): Effect.fn.Return<
  NonNullable<ExecutionEnvironmentCapabilities["terminalHost"]>,
  never,
  FileSystem.FileSystem | Path.Path
> {
  const fs = yield* FileSystem.FileSystem;
  const platform = yield* HostProcess.Platform;
  if (platform === "win32") return "windows";
  if (platform === "linux") {
    const status = yield* fs
      .readFileString(options?.status ?? "/proc/self/status")
      .pipe(Effect.orElseSucceed(() => ""));
    if (/^(?:NoNewPrivs|Seccomp):\s*[1-9]/m.test(status)) return "restricted";
    const [major = 0, minor = 0] = (yield* HostProcess.KernelRelease).split(".").map(Number);
    if (major < 6 || (major === 6 && minor < 5)) return "old-linux";
  }
  for (const candidate of options?.candidates ?? (yield* terminalHostCandidates)) {
    if (yield* fs.exists(candidate).pipe(Effect.orElseSucceed(() => false))) return "available";
  }
  return "missing";
});
