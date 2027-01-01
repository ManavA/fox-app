import { MemorySyncError, type MemorySyncFailureReason } from "@t3tools/contracts/pairing";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as Foxdb from "../project/Foxdb.ts";

const MAX_PACKET_BYTES = 4 * 1024 * 1024;
const PROTOCOL = 1;

/**
 * fox-db takes these commands from a person only, and reads an agent out of any of these. Fox runs
 * them for the person in its settings, so what Fox itself was started with must not count. fox-db
 * still refuses when an agent is among the parent processes.
 */
export const NO_AGENT = {
  CLAUDECODE: "",
  CLAUDE_CODE_SESSION_ID: "",
  CODEX_SESSION_ID: "",
  CODEX_THREAD_ID: "",
  FOXDB_AGENT: "",
  FOXDB_HARNESS: "",
  FOXDB_SESSION: "",
  OPENCODE_SESSION_ID: "",
};

const Status = Schema.fromJsonString(
  Schema.Struct({
    protocol: Schema.Int,
    projects: Schema.Array(
      Schema.Struct({ folder: Schema.NullOr(Schema.String), held_back: Schema.Int }),
    ),
    all: Schema.Struct({ on: Schema.Boolean }),
    peers: Schema.Array(
      Schema.Struct({
        peer: Schema.String,
        last: Schema.Number,
        waiting: Schema.Array(Schema.Struct({ key: Schema.String, label: Schema.String })),
      }),
    ),
  }),
);
export type FoxSyncStatus = typeof Status.Type;
const decodeStatus = Schema.decodeUnknownOption(Status);
const Applied = Schema.fromJsonString(
  Schema.Struct({ again: Schema.Boolean, complete: Schema.Boolean }),
);
const decodeApplied = Schema.decodeUnknownOption(Applied);

const nothing: FoxSyncStatus = {
  protocol: PROTOCOL,
  projects: [],
  all: { on: false },
  peers: [],
};

const REFUSALS: ReadonlyArray<readonly [text: RegExp, reason: MemorySyncFailureReason]> = [
  [/requires a person at the CLI/u, "agent"],
  [/needs another fox version/u, "versions"],
  [/this would join two projects|already syncs here as project/u, "matched"],
];

const failed = (reason: MemorySyncFailureReason) => new MemorySyncError({ reason });

/** `fox mem sync` as the person runs it. */
export class FoxPerson extends Context.Service<
  FoxPerson,
  {
    readonly status: Effect.Effect<FoxSyncStatus, MemorySyncError>;
    /** The top of the checkout that holds `workspaceRoot`: fox-db shares whole repositories. */
    readonly folderOf: (workspaceRoot: string) => Effect.Effect<string>;
    /** Null for the notes that belong to no single project. */
    readonly set: (folder: string | null, on: boolean) => Effect.Effect<void, MemorySyncError>;
    readonly map: (folder: string, key: string) => Effect.Effect<void, MemorySyncError>;
    readonly changes: (peer: string) => Effect.Effect<string, MemorySyncError>;
    /** `name` is what notes call the computer when they say that a person there wrote them. */
    readonly apply: (
      peer: string,
      name: string,
      packet: string,
    ) => Effect.Effect<{ readonly again: boolean; readonly complete: boolean }, MemorySyncError>;
  }
>()("t3/pairing/FoxPerson") {}

const make = Effect.gen(function* () {
  const runner = yield* ProcessRunner.ProcessRunner;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const storeHome = yield* Foxdb.makeStoreHome;
  const find = yield* Foxdb.makeExecutableFinder;
  const oneAtATime = yield* Semaphore.make(1);
  /** The programs that know the command. An update can replace one that does not. */
  const able = new Set<string>();

  const spawn = (executable: string, cwd: string, args: ReadonlyArray<string>, stdin?: string) =>
    runner
      .run({
        command: executable,
        args,
        cwd,
        env: { ...NO_AGENT, FOXDB_HOME: storeHome(), FOXDB_NO_DAEMON: "1" },
        timeout: "30 seconds",
        maxOutputBytes: MAX_PACKET_BYTES,
        ...(stdin === undefined ? {} : { stdin }),
      })
      .pipe(
        Effect.tapError((error) =>
          Effect.logWarning("fox mem sync did not finish", { error: error._tag }),
        ),
        Effect.mapError(() => failed("failed")),
      );

  // Its help opens no store: a newer fox-db upgrades the store it opens. One without --name would
  // store another computer's notes as this person's.
  const program = Effect.gen(function* () {
    const executable = yield* find("fox");
    if (executable === undefined) return yield* failed("missing");
    if (able.has(executable)) return executable;
    const { stdout, stderr } = yield* spawn(executable, stateDir, ["--help"]);
    const help = `${stdout}${stderr}`;
    if (!help.includes("mem sync") || !help.includes("[--name NAME]")) return yield* failed("old");
    able.add(executable);
    return executable;
  });

  const run = Effect.fn("FoxPerson.run")(function* (
    args: ReadonlyArray<string>,
    options: { readonly cwd?: string; readonly stdin?: string } = {},
  ) {
    const executable = yield* program;
    const output = yield* spawn(
      executable,
      options.cwd ?? stateDir,
      ["mem", "sync", ...args],
      options.stdin,
    );
    if (output.code === 0) return output.stdout;
    const reason = REFUSALS.find(([text]) => text.test(output.stderr))?.[1] ?? "failed";
    yield* Effect.logWarning("fox mem sync failed", { verb: args[0], code: output.code, reason });
    return yield* failed(reason);
  }, oneAtATime.withPermits(1));

  const stored = fs
    .exists(path.join(storeHome(), "fox.db"))
    .pipe(Effect.orElseSucceed(() => false));

  return FoxPerson.of({
    status: Effect.gen(function* () {
      if (!(yield* stored)) {
        yield* oneAtATime.withPermits(1)(program);
        return nothing;
      }
      const status = decodeStatus(yield* run(["status", "--json"]));
      if (Option.isNone(status)) return yield* failed("failed");
      return status.value.protocol === PROTOCOL ? status.value : yield* failed("versions");
    }),
    folderOf: Effect.fn("FoxPerson.folderOf")(function* (workspaceRoot) {
      const top = yield* runner
        .run({
          command: "git",
          args: ["rev-parse", "--show-toplevel"],
          cwd: workspaceRoot,
          timeout: "10 seconds",
        })
        .pipe(
          Effect.map(({ code, stdout }) => (code === 0 ? stdout.trim() : "")),
          Effect.orElseSucceed(() => ""),
        );
      const folder = top === "" ? workspaceRoot : top;
      return yield* fs.realPath(folder).pipe(Effect.orElseSucceed(() => folder));
    }),
    set: Effect.fn("FoxPerson.set")(function* (folder, on) {
      const verb = on ? "on" : "off";
      if (folder === null) yield* run([verb, "--scope", "all"]);
      else yield* run([verb], { cwd: folder });
    }),
    map: Effect.fn("FoxPerson.map")(function* (folder, key) {
      yield* run(["map", key], { cwd: folder });
    }),
    changes: Effect.fn("FoxPerson.changes")((peer) => run(["changes", "--peer", peer])),
    apply: Effect.fn("FoxPerson.apply")(function* (peer, name, packet) {
      const args = ["apply", "--peer", peer, "--name", name];
      const applied = decodeApplied(yield* run(args, { stdin: packet }));
      return Option.isSome(applied) ? applied.value : yield* failed("failed");
    }),
  });
});

export const layer = Layer.effect(FoxPerson, make);
