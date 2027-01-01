// oxlint-disable-next-line effecttsgo/node-builtin-import -- Resolve paths for the selected host platform.
import * as NodePath from "node:path";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  parseCliVersionResult,
  providerProbeEnvironment,
  spawnAndCollect,
} from "@t3tools/provider-core/server/snapshotProbe";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveSpawnCommand, SpawnExecutableResolution } from "@t3tools/shared/shell";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as ChildProcess from "effect/process/ChildProcess";

type ProviderExecutable = NonNullable<ServerProvider["executable"]>;

export const resolveProviderExecutable = Effect.fn("resolveProviderExecutable")(function* (input: {
  readonly command: string;
  readonly defaultCommand: string;
  readonly env: NodeJS.ProcessEnv;
  readonly bundledPath?: string | undefined;
}) {
  const fs = yield* FileSystem.FileSystem;
  const platform = yield* HostProcess.Platform;
  const path = platform === "win32" ? NodePath.win32 : NodePath.posix;
  const resolve = yield* SpawnExecutableResolution;
  const resolveCommand = (command: string, env = input.env) =>
    Effect.promise(async () => resolve(command, platform, env)).pipe(
      Effect.map((candidate) => (candidate ? path.resolve(candidate) : undefined)),
    );
  const selectedPath = yield* resolveCommand(input.command);
  if (!selectedPath) return undefined;

  const canonicalPath = (candidate: string) =>
    fs.realPath(candidate).pipe(Effect.orElseSucceed(() => candidate));
  const current = yield* canonicalPath(selectedPath);
  const bundledPath =
    input.bundledPath && path.isAbsolute(input.bundledPath)
      ? yield* resolveCommand(input.bundledPath)
      : undefined;
  const bundled = bundledPath ? yield* canonicalPath(bundledPath) : undefined;
  const pathValue = input.env.PATH ?? input.env.Path ?? input.env.path;
  const entries = pathValue ? pathValue.split(path.delimiter) : [];
  const candidates = yield* Effect.forEach(
    new Set(entries),
    (entry) =>
      resolveCommand(input.defaultCommand, {
        ...input.env,
        PATH: entry === "" && platform !== "win32" ? "." : entry,
      }),
    { concurrency: 8 },
  );
  const seen = new Set([current]);
  const alternatives = yield* Effect.forEach([...candidates, bundledPath], (candidate) =>
    Effect.gen(function* () {
      if (!candidate) return undefined;
      const canonical = yield* canonicalPath(candidate);
      if (seen.has(canonical)) return undefined;
      seen.add(canonical);
      return candidate;
    }),
  );
  const probeEnv = providerProbeEnvironment(input.env);
  const versions = yield* Effect.forEach(
    alternatives.filter((candidate) => candidate !== undefined),
    (candidate) =>
      Effect.gen(function* () {
        const command = yield* resolveSpawnCommand(candidate, ["--version"], { env: probeEnv });
        const result = yield* spawnAndCollect(
          candidate,
          ChildProcess.make(command.command, command.args, {
            env: probeEnv,
            shell: command.shell,
          }),
          { maxStdoutBytes: 4096 },
        );
        return parseCliVersionResult(
          result,
          (output) =>
            /\bv?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)(?=\s|\)|$)/u.exec(output)?.[1] ?? null,
        );
      }).pipe(
        Effect.timeout("2 seconds"),
        Effect.orElseSucceed(() => null),
        Effect.map((version) => ({ path: candidate, version })),
      ),
    { concurrency: 4 },
  );

  return {
    path: selectedPath,
    source: current === bundled ? "bundled" : "local",
    ...(versions.length > 0 ? { alternatives: versions } : {}),
  } satisfies ProviderExecutable;
});
