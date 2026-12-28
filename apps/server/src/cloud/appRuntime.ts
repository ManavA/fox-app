// oxlint-disable effecttsgo/node-builtin-import -- Reads app.asar around Electron's fs patch and runs cp.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import {
  PINNED_RUNTIME_PRUNED_PREFIX,
  PINNED_RUNTIME_STAGING_PREFIX,
  PinnedRuntimeInstallError,
  type PinnedRuntimePaths,
  pinnedRuntimeInstallLock,
  pinnedRuntimePaths,
} from "./pinnedRuntime.ts";

/** The desktop app that runs this command, which the service can be installed from without a release. */
export interface AppRuntimeSource {
  /** The macOS bundle, or the directory with the executable on Linux. */
  readonly appDir: string;
  /** Both relative to `appDir`. */
  readonly executable: string;
  readonly entry: string;
  /** Changes with the app's contents, unlike the version of a rebuilt app. */
  readonly build: string;
}

const APP_BUILD_FILE = ".app-build";
const APP_DIR = "app";

const failedWhile = (step: string) => (cause: unknown) =>
  new PinnedRuntimeInstallError({ step, cause });

/** The archive's header lists a hash of every file in it, so it stands for the whole app. */
async function readAsarBuild(archive: string): Promise<string> {
  const electron = process as NodeJS.Process & { noAsar?: boolean };
  const previous = electron.noAsar;
  electron.noAsar = true;
  try {
    const file = await NodeFSP.open(archive, "r");
    try {
      const size = Buffer.alloc(8);
      await file.read(size, 0, 8, 0);
      const header = Buffer.alloc(size.readUInt32LE(4));
      await file.read(header, 0, header.length, 8);
      return NodeCrypto.createHash("sha256").update(header).digest("hex");
    } finally {
      await file.close();
    }
  } finally {
    electron.noAsar = previous;
  }
}

export const resolveAppRuntimeSource = Effect.fn("cloud.app_runtime.resolve_source")(
  function* (input: { readonly execPath: string; readonly entryPath: string }) {
    const path = yield* Path.Path;
    const platform = yield* HostProcess.Platform;
    const bundle = /^(.*\.app)\/Contents\/MacOS\/[^/]+$/.exec(input.execPath)?.[1];
    const appDir = platform === "darwin" ? bundle : path.dirname(input.execPath);
    const entry = appDir === undefined ? ".." : path.relative(appDir, input.entryPath);
    const archive = /^(.*\.asar)\//.exec(input.entryPath)?.[1];
    if (
      platform === "win32" ||
      appDir === undefined ||
      archive === undefined ||
      entry.startsWith("..")
    ) {
      return yield* new PinnedRuntimeInstallError({ step: "finding the installed Fox app" });
    }
    const build = yield* Effect.tryPromise({
      try: () => readAsarBuild(archive),
      catch: failedWhile("reading the installed Fox app"),
    });
    return {
      appDir,
      executable: path.relative(appDir, input.execPath),
      entry,
      build,
    } satisfies AppRuntimeSource;
  },
);

const runCp = (args: ReadonlyArray<string>) =>
  new Promise<boolean>((resolve) => {
    NodeChildProcess.spawn("cp", args, { stdio: "ignore" })
      .once("error", () => resolve(false))
      .once("exit", (code) => resolve(code === 0));
  });

/** Clones where the file system can, so a copy of the app takes no space of its own. */
async function copyApp(platform: NodeJS.Platform, from: string, to: string): Promise<void> {
  const clone = platform === "darwin" ? ["-c", "-p", "-R"] : ["-a", "--reflink=auto"];
  if (await runCp([...clone, from, to])) return;
  await NodeFSP.rm(to, { recursive: true, force: true });
  if (!(await runCp(["-p", "-R", from, to]))) throw new Error(`cp could not copy ${from}`);
}

const shellWord = (value: string) => `'${value.replaceAll("'", `'"'"'`)}'`;

/** The launch agent runs a copy of this script from `runtime/launcher`, which holds no app. */
const appRuntimeScript = (version: string, source: AppRuntimeSource) =>
  [
    "#!/bin/sh",
    "here=${0%/*}",
    `[ -d "$here/${APP_DIR}" ] || here="$here/../versions/"${shellWord(version)}`,
    "export ELECTRON_RUN_AS_NODE=1",
    `exec "$here/${APP_DIR}/"${shellWord(source.executable)} "$here/${APP_DIR}/"${shellWord(source.entry)} "$@"`,
    "",
  ].join("\n");

/** Whether the runtime of `version` is a copy of exactly this app. */
export const isAppRuntimeCurrent = Effect.fn("cloud.app_runtime.is_current")(function* (
  paths: PinnedRuntimePaths,
  source: AppRuntimeSource,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const build = yield* fs
    .readFileString(path.join(paths.versionDir, APP_BUILD_FILE))
    .pipe(Effect.orElseSucceed(() => ""));
  return build === source.build;
});

const installAppRuntimeUnlocked = Effect.fn("cloud.app_runtime.install")(function* <E, R>(input: {
  readonly baseDir: string;
  readonly version: string;
  readonly source: AppRuntimeSource;
  readonly validate: (paths: PinnedRuntimePaths) => Effect.Effect<void, E, R>;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const paths = pinnedRuntimePaths(path, input.baseDir, input.version, platform);
  if (yield* isAppRuntimeCurrent(paths, input.source)) {
    yield* input.validate(paths);
    return paths;
  }
  const versionsDir = path.dirname(paths.versionDir);
  const failed = Effect.mapError(failedWhile("copying the Fox app"));
  yield* fs.makeDirectory(versionsDir, { recursive: true }).pipe(failed);
  return yield* Effect.acquireUseRelease(
    fs
      .makeTempDirectory({ directory: versionsDir, prefix: PINNED_RUNTIME_STAGING_PREFIX })
      .pipe(failed),
    (staging) =>
      Effect.gen(function* () {
        const staged: PinnedRuntimePaths = {
          versionDir: staging,
          entryPath: path.join(staging, path.basename(paths.entryPath)),
          sentinelPath: path.join(staging, path.basename(paths.sentinelPath)),
        };
        yield* Effect.tryPromise({
          try: () => copyApp(platform, input.source.appDir, path.join(staging, APP_DIR)),
          catch: failedWhile("copying the Fox app"),
        });
        yield* fs
          .writeFileString(staged.entryPath, appRuntimeScript(input.version, input.source), {
            mode: 0o755,
          })
          .pipe(failed);
        yield* input.validate(staged);
        yield* fs
          .writeFileString(path.join(staging, APP_BUILD_FILE), input.source.build)
          .pipe(
            Effect.andThen(fs.writeFileString(staged.sentinelPath, `${input.version}\n`)),
            failed,
          );
        // A server may still run from the old copy; it restarts from the new one right after this.
        const replaced = path.join(
          versionsDir,
          `${PINNED_RUNTIME_PRUNED_PREFIX}${path.basename(staging)}`,
        );
        const replaces = yield* fs.exists(paths.versionDir).pipe(failed);
        if (replaces) yield* fs.rename(paths.versionDir, replaced).pipe(failed);
        yield* fs.rename(staging, paths.versionDir).pipe(
          Effect.tapError(() =>
            replaces ? fs.rename(replaced, paths.versionDir).pipe(Effect.ignore) : Effect.void,
          ),
          failed,
        );
        if (replaces) {
          yield* fs.remove(replaced, { recursive: true, force: true }).pipe(Effect.ignore);
        }
        return paths;
      }),
    (staging) => fs.remove(staging, { recursive: true, force: true }).pipe(Effect.ignore),
  );
});

export const installAppRuntime: typeof installAppRuntimeUnlocked = (input) =>
  pinnedRuntimeInstallLock.withPermit(installAppRuntimeUnlocked(input));
