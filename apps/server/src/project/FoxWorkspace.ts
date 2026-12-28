import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { FoxError } from "@t3tools/contracts/fox";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import * as Foxdb from "./Foxdb.ts";
import * as ProjectService from "./ProjectService.ts";

const REUSE_MS = 10_000;
const light = { timeout: "20 seconds", maxOutputBytes: 256 * 1024 } as const;
const wide = { timeout: "20 seconds", maxOutputBytes: 1024 * 1024 } as const;
const heavy = { timeout: "120 seconds", maxOutputBytes: 1024 * 1024 } as const;

/** `answers` are the exit codes that come with JSON. */
const COMMANDS = {
  ready: { ...heavy, answers: [0, 3, 5] },
  radar: { ...heavy, answers: [0, 3] },
  map: { ...wide, answers: [0] },
  why: { ...wide, answers: [0] },
  check: { ...light, answers: [0, 3] },
  code: { ...light, answers: [0] },
  mem: { ...light, answers: [0] },
} as const satisfies Record<string, { readonly answers: ReadonlyArray<number> }>;

/** What fox prints when it exits without an answer. */
const FAILURES = [
  [/no store yet|project not indexed|is a linked worktree; fox indexes /u, "unindexed"],
  [/this checkout has no commit yet/u, "no-commit"],
  [/not inside a Git checkout/u, "no-git"],
] as const;

export type FoxArguments = readonly [keyof typeof COMMANDS, ...ReadonlyArray<string>];

/** A workspace, and where it sits in its Git checkout: fox prints paths from the checkout's top. */
export interface FoxCheckout {
  readonly cwd: string;
  /** Empty at the top, else `sub/folder/`. */
  readonly prefix: string;
}

export interface FoxInstallation {
  readonly executable: string;
  /** The indexed root that covers the workspace, null when none does, undefined when fox could not say. */
  readonly root: string | null | undefined;
}

export class FoxWorkspace extends Context.Service<
  FoxWorkspace,
  {
    readonly resolve: (input: {
      readonly projectId: ProjectId;
      readonly threadId?: ThreadId | undefined;
    }) => Effect.Effect<string, FoxError>;
    readonly memoryStorePath: string;
    readonly inspect: (
      cwd: string,
      allowLegacy?: boolean,
    ) => Effect.Effect<FoxInstallation, FoxError>;
    /** One fox process that answers JSON, its keys in camelCase. */
    readonly answer: <A>(
      executable: string,
      cwd: string,
      args: FoxArguments,
      schema: Schema.Decoder<A>,
    ) => Effect.Effect<A, FoxError>;
    /**
     * `inspect` and `answer` for the views several clients open at once: equal requests share one
     * process and its answer for ten seconds, and one `ready` or `radar` runs at a time.
     */
    readonly share: <A>(
      cwd: string,
      args: FoxArguments,
      schema: Schema.Decoder<A>,
      fresh: boolean | undefined,
    ) => Effect.Effect<A, FoxError>;
    readonly run: (
      executable: string,
      cwd: string,
      args: ReadonlyArray<string>,
    ) => Effect.Effect<ProcessRunner.ProcessRunOutput, ProcessRunner.ProcessRunError>;
    readonly testDiff: (
      executable: string,
      cwd: string,
      base: string,
    ) => Effect.Effect<ProcessRunner.ProcessRunOutput, ProcessRunner.ProcessRunError>;
    readonly checkout: (cwd: string) => Effect.Effect<FoxCheckout>;
    /** Whether `cwd` is the top of a repository's main checkout, not a linked worktree. */
    readonly isMainCheckout: (cwd: string) => Effect.Effect<boolean>;
    /** The row with its path inside the workspace, or null when the file is not there. */
    readonly localize: <T extends { readonly path: string }>(
      checkout: FoxCheckout,
      row: T,
    ) => Effect.Effect<T | null>;
  }
>()("t3/project/FoxWorkspace") {}

const parseJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

function camelCaseKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(camelCaseKeys);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, field]) => [
      key.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase()),
      camelCaseKeys(field),
    ]),
  );
}

interface Flight {
  fiber: Fiber.Fiber<unknown, FoxError> | undefined;
  waiters: number;
}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const workspacePaths = yield* WorkspacePaths.WorkspacePaths;
  const runner = yield* ProcessRunner.ProcessRunner;
  const projects = yield* ProjectService.ProjectService;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const hostEnvironment = yield* HostProcess.Environment;
  const hostCwd = yield* HostProcess.WorkingDirectory;
  const home = yield* HostProcess.HomeDirectory;
  const findExecutable = yield* Foxdb.makeExecutableFinder;
  const scope = yield* Effect.scope;
  const heavySlot = yield* Semaphore.make(1);
  const env = {
    // A read can start an index run. Claude's own notes stay out of that one too.
    FOXDB_NO_GLOBAL: "1",
    FOXDB_HOME: path.resolve(hostCwd, hostEnvironment.FOXDB_HOME ?? path.join(home, ".foxdb")),
    FOXDB_NO_DAEMON: "1",
    FOXDB_SESSION: "",
  };

  const resolveWorkspace = Effect.fn("FoxWorkspace.resolveWorkspace")(function* (input: {
    readonly projectId: ProjectId;
    readonly threadId?: ThreadId | undefined;
  }) {
    const project = Option.getOrUndefined(yield* projects.getById(input.projectId));
    if (!project) return undefined;
    const thread =
      input.threadId === undefined ? null : yield* threads.getThreadShell(input.threadId);
    if (input.threadId !== undefined && (!thread || thread.projectId !== project.id)) {
      return undefined;
    }
    const workspace = yield* workspacePaths.normalizeWorkspaceRoot(
      thread?.worktreePath ?? project.workspaceRoot,
    );
    return yield* fs.realPath(workspace);
  });

  const resolve: FoxWorkspace["Service"]["resolve"] = Effect.fn("FoxWorkspace.resolve")(
    function* (input) {
      const cwd = yield* resolveWorkspace(input).pipe(
        Effect.tapError((error) => Effect.logWarning("Could not resolve the Fox workspace", error)),
        Effect.mapError(() => new FoxError({ reason: "failed" })),
      );
      if (cwd === undefined) return yield* new FoxError({ reason: "not-found" });
      return cwd;
    },
  );

  const run: FoxWorkspace["Service"]["run"] = (executable, cwd, args) =>
    runner.run({ command: executable, args, cwd, env, ...light });

  const testDiff: FoxWorkspace["Service"]["testDiff"] = (executable, cwd, base) =>
    runner.run({
      command: executable,
      args: ["tests", "diff", "--run", "--base", base, "--json"],
      cwd,
      env,
      timeout: "5 minutes",
      maxOutputBytes: 1024 * 1024,
    });
  const inspect: FoxWorkspace["Service"]["inspect"] = Effect.fn("FoxWorkspace.inspect")(
    function* (cwd, allowLegacy) {
      const executable = yield* findExecutable("fox");
      if (executable === undefined) return yield* new FoxError({ reason: "missing" });
      const stdout = (args: ReadonlyArray<string>) =>
        run(executable, cwd, args).pipe(
          Effect.map((output) => (output.code === 0 ? output.stdout : "")),
          Effect.orElseSucceed(() => ""),
        );
      // Fails with "store is busy" while foxd has the store's journal open, so the version comes
      // from --version then and the index root stays unknown.
      const status = Option.getOrUndefined(
        Foxdb.decodeWorkspaceStatus(
          yield* stdout(["status", "--workspace", cwd, "--read-only", "--json"]),
        ),
      );
      const version = Foxdb.readVersion(
        executable,
        status ? `fox ${status.fox_version}` : yield* stdout(["--version"]),
      );
      if (version.state === "too-old" && !allowLegacy)
        return yield* new FoxError({ reason: "too-old" });
      // Several verbs create a missing store; a view must not.
      if (status?.store.schema === null) return yield* new FoxError({ reason: "unindexed" });
      return { executable, root: status && (status.indexed ? status.root : null) };
    },
  );

  const answer: FoxWorkspace["Service"]["answer"] = Effect.fn("FoxWorkspace.answer")(
    function* (executable, cwd, args, schema) {
      const { answers, timeout, maxOutputBytes } = COMMANDS[args[0]];
      const output = yield* runner
        .run({ command: executable, args, cwd, env, timeout, maxOutputBytes })
        .pipe(
          Effect.tapError((error) => Effect.logWarning(`fox ${args[0]} did not finish`, error)),
          Effect.mapError(
            (error) =>
              new FoxError({
                reason: error._tag === "ProcessTimeoutError" ? "timed-out" : "failed",
              }),
          ),
        );
      // Usage error: this fox does not know the verb.
      if (output.code === 2) return yield* new FoxError({ reason: "too-old" });
      if (!answers.some((code) => code === output.code)) {
        yield* Effect.logWarning(`fox ${args[0]} failed`, { exitCode: output.code });
        const cause = FAILURES.find(([text]) => text.test(output.stderr));
        return yield* new FoxError({ reason: cause?.[1] ?? "failed" });
      }
      return yield* parseJson(output.stdout).pipe(
        Effect.flatMap((json) => Schema.decodeUnknownEffect(schema)(camelCaseKeys(json))),
        Effect.tapError(() => Effect.logWarning(`fox ${args[0]} printed an unknown answer`)),
        Effect.mapError(() => new FoxError({ reason: "failed" })),
      );
    },
  );

  const flights = new Map<string, Flight>();
  const recent = new Map<string, { readonly at: number; readonly value: unknown }>();

  const share: FoxWorkspace["Service"]["share"] = <A>(
    cwd: string,
    args: FoxArguments,
    schema: Schema.Decoder<A>,
    fresh: boolean | undefined,
  ) => {
    const key = JSON.stringify([cwd, ...args]);
    const work = Effect.gen(function* () {
      const { executable } = yield* inspect(cwd);
      return yield* answer(executable, cwd, args, schema);
    });
    const start = Effect.fnUntraced(function* () {
      const flight: Flight = { fiber: undefined, waiters: 0 };
      flights.set(key, flight);
      flight.fiber = yield* (
        args[0] === "ready" || args[0] === "radar" ? heavySlot.withPermits(1)(work) : work
      ).pipe(
        Effect.tap((value) =>
          Effect.map(Clock.currentTimeMillis, (at) => {
            for (const [old, result] of recent) {
              if (at - result.at >= REUSE_MS) recent.delete(old);
            }
            recent.set(key, { at, value });
          }),
        ),
        Effect.ensuring(
          Effect.sync(() => {
            if (flights.get(key) === flight) flights.delete(key);
          }),
        ),
        Effect.forkIn(scope),
      );
      return flight;
    });
    return Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const running = flights.get(key);
        const last = recent.get(key);
        if (!running && !fresh && last) {
          if ((yield* Clock.currentTimeMillis) - last.at < REUSE_MS) return last.value;
        }
        const flight = running ?? (yield* start());
        const { fiber } = flight;
        if (fiber === undefined) return yield* Effect.die("A fox request has no process");
        flight.waiters++;
        return yield* restore(Fiber.join(fiber)).pipe(
          Effect.ensuring(
            Effect.suspend(() => {
              flight.waiters--;
              if (flight.waiters > 0 || flights.get(key) !== flight) return Effect.void;
              flights.delete(key);
              return Fiber.interrupt(fiber);
            }),
          ),
        );
      }),
    ) as Effect.Effect<A, FoxError>;
  };

  const git = (cwd: string, args: ReadonlyArray<string>) =>
    run("git", cwd, ["rev-parse", ...args]).pipe(
      Effect.map((output) =>
        output.code === 0 && !output.stdoutInvalidUtf8 ? output.stdout.split(/\r?\n/u) : [],
      ),
      Effect.orElseSucceed(() => []),
    );

  const checkout: FoxWorkspace["Service"]["checkout"] = (cwd) =>
    git(cwd, ["--show-prefix"]).pipe(Effect.map(([prefix = ""]) => ({ cwd, prefix })));

  const isMainCheckout: FoxWorkspace["Service"]["isMainCheckout"] = (cwd) =>
    git(cwd, ["--show-prefix", "--git-dir", "--git-common-dir"]).pipe(
      Effect.map(
        ([prefix, gitDir, commonDir]) =>
          prefix === "" && gitDir !== undefined && gitDir !== "" && gitDir === commonDir,
      ),
    );

  const localize: FoxWorkspace["Service"]["localize"] = ({ cwd, prefix }, row) =>
    !row.path.startsWith(prefix)
      ? Effect.succeed(null)
      : workspacePaths
          .resolveRelativePathWithinRoot({
            workspaceRoot: cwd,
            relativePath: row.path.slice(prefix.length),
          })
          .pipe(
            Effect.flatMap(({ absolutePath, relativePath }) =>
              fs.realPath(absolutePath).pipe(
                Effect.flatMap((resolved) =>
                  workspacePaths.resolveRelativePathWithinRoot({
                    workspaceRoot: cwd,
                    relativePath: path.relative(cwd, resolved),
                  }),
                ),
                Effect.as({ ...row, path: relativePath }),
              ),
            ),
            Effect.orElseSucceed(() => null),
          );

  return FoxWorkspace.of({
    memoryStorePath: path.join(env.FOXDB_HOME, "fox.db"),
    resolve,
    inspect,
    answer,
    share,
    run,
    testDiff,
    checkout,
    isMainCheckout,
    localize,
  });
});

export const layer = Layer.effect(FoxWorkspace, make);
