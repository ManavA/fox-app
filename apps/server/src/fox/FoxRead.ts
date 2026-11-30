import {
  type FoxEntry,
  FoxReadError,
  type FoxReadInput,
  FoxReadResult,
  type ProjectId,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { SpawnExecutableResolution } from "@t3tools/shared/shell";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- execFile bounds stdout and stderr for this CLI.
import * as NodeChildProcess from "node:child_process";
import { ProjectStoreV2, type ProjectStoreV2Error } from "../orchestration-v2/ProjectStore.ts";

export class FoxRead extends Context.Service<
  FoxRead,
  {
    readonly read: (input: FoxReadInput) => Effect.Effect<FoxReadResult, FoxReadError>;
  }
>()("t3/fox/FoxRead") {}

export class FoxCommandError extends Schema.TaggedError<FoxCommandError>()("FoxCommandError", {
  reason: Schema.Literals(["unsupported", "unavailable", "unindexed", "failed"]),
}) {}

const isFoxCommandError = Schema.is(FoxCommandError);
const decodeJson = Schema.decodeEffect(Schema.fromJsonString(FoxReadResult));
const boardKinds = new Set([
  "packet",
  "handoff",
  "request",
  "report",
  "claim",
  "decision",
  "question",
]);

function readError(reason: FoxReadError["reason"]): FoxReadError {
  const messages = {
    unavailable: "The fox CLI is unavailable on this host.",
    unindexed: "This project is not indexed in foxdb.",
    "project-not-found": "The project could not be found.",
    failed: "The fox CLI could not return a memory page.",
  };
  return new FoxReadError({ reason, message: messages[reason] });
}

const commandReadError = (error: FoxCommandError) =>
  readError(error.reason === "unsupported" ? "failed" : error.reason);

const legacyRow = /^(h:[0-9a-f]+) ([a-z-]+) (\d{4}-\d{2}-\d{2}) (\S+?)(?: #(.+?))? {2}(.*)$/;
const legacyCursor = /^\+\d+ more \(answer cut\) · cursor=(\d+)$/;

function readLegacyPage(output: string): FoxReadResult | undefined {
  const content = output.trim();
  if (!content || content === "no handoffs yet (fox_memory op=post)") {
    return { entries: [], nextCursor: null };
  }

  const lines = content.split(/\r?\n/);
  const cursor = legacyCursor.exec(lines.at(-1) ?? "")?.[1];
  if (cursor !== undefined) lines.pop();
  const entries: FoxEntry[] = [];
  for (const line of lines) {
    const fields = legacyRow.exec(line);
    if (!fields) {
      const previous = entries.pop();
      if (!previous) return undefined;
      entries.push({ ...previous, title: previous.title + "\n" + line });
      continue;
    }
    const [, id, kind, date, author, topic, description = ""] = fields;
    if (id === undefined || kind === undefined || date === undefined || author === undefined) {
      return undefined;
    }
    const claim = /  \[claimed by (.+)\]$/.exec(description);
    const title = description.slice(0, claim?.index).split("  @")[0] ?? "";
    entries.push({
      id,
      kind,
      date,
      author: author === "-" ? null : author,
      title,
      topic: topic ?? null,
      claimedBy: claim?.[1] ?? null,
      parentId: null,
    });
  }
  return { entries, nextCursor: cursor === undefined ? null : Number(cursor) };
}

export const makeRead = (
  getProject: (
    id: ProjectId,
  ) => Effect.Effect<Option.Option<{ readonly workspaceRoot: string }>, ProjectStoreV2Error>,
  run: (cwd: string, args: ReadonlyArray<string>) => Effect.Effect<string, FoxCommandError>,
) =>
  Effect.fn("FoxRead.read")(function* (input: FoxReadInput) {
    const project = yield* getProject(input.projectId).pipe(
      Effect.mapError(() => readError("failed")),
    );
    if (Option.isNone(project)) return yield* readError("project-not-found");

    const cwd = project.value.workspaceRoot;
    const query = input.query?.trim();
    const foldedQuery = query?.toLowerCase();
    let legacySearch: string | undefined;
    let command = input.view === "board" ? "board" : "mem";
    let cursor = input.cursor ?? 0;
    for (let page = 0; page < 4; page++) {
      const args = ["read", "--json", "--cursor", String(cursor), "--budget", "1000"];
      const output = yield* run(cwd, [
        command,
        ...args,
        ...(legacySearch ? [legacySearch] : []),
      ]).pipe(
        Effect.catch((error) => {
          if (command !== "board" || error.reason !== "unsupported") return Effect.fail(error);
          command = "mem";
          return run(cwd, [command, ...args]);
        }),
        Effect.mapError(commandReadError),
      );
      const result = yield* decodeJson(output).pipe(
        Effect.catch(() => {
          const legacy = readLegacyPage(output);
          if (legacy === undefined) return Effect.fail(readError("failed"));
          if (!legacySearch && command === "mem" && query && !/[%_\u0000]/.test(query)) {
            // Legacy fox strips '%' for LIKE matching. The prefix prevents flag parsing and
            // the project-independent direct lookup for h: handles.
            legacySearch = "%" + query;
            return run(cwd, [command, ...args, legacySearch]).pipe(
              Effect.mapError(commandReadError),
              Effect.flatMap((searched) => {
                const matching = readLegacyPage(searched);
                return matching === undefined
                  ? Effect.fail(readError("failed"))
                  : Effect.succeed(matching);
              }),
            );
          }
          return Effect.succeed(legacy);
        }),
      );
      const nextCursor = result.nextCursor;
      if (nextCursor !== null && (!Number.isSafeInteger(nextCursor) || nextCursor <= cursor)) {
        return yield* readError("failed");
      }
      const entries = result.entries.filter(
        (entry) =>
          (input.view !== "board" || command === "board" || boardKinds.has(entry.kind)) &&
          (input.kind === undefined || entry.kind === input.kind) &&
          (input.reference === undefined || entry.id === input.reference) &&
          (legacySearch !== undefined ||
            !foldedQuery ||
            [
              entry.id,
              entry.kind,
              entry.title,
              entry.body,
              entry.topic,
              entry.author,
              entry.claimedBy,
              entry.parentId,
            ].some((value) => value?.toLowerCase().includes(foldedQuery))),
      );
      if (entries.length > 0 || nextCursor === null) {
        return { entries, nextCursor: input.reference === undefined ? nextCursor : null };
      }
      cursor = nextCursor;
    }
    return { entries: [], nextCursor: cursor };
  });

const make = Effect.gen(function* () {
  const projects = yield* ProjectStoreV2;
  const resolveExecutable = yield* SpawnExecutableResolution;
  const environment = yield* HostProcess.Environment;
  const platform = yield* HostProcess.Platform;
  const hostCwd = yield* HostProcess.WorkingDirectory;
  const home = yield* HostProcess.HomeDirectory;
  const path = yield* Path.Path;
  const fileSystem = yield* FileSystem.FileSystem;
  const env = {
    ...environment,
    FOXDB_HOME: path.resolve(hostCwd, environment.FOXDB_HOME ?? path.join(home, ".foxdb")),
  };

  const run = Effect.fn("FoxRead.run")(function* (cwd: string, args: ReadonlyArray<string>) {
    const executable = yield* Effect.tryPromise({
      try: async () => resolveExecutable("fox", platform, environment),
      catch: () => new FoxCommandError({ reason: "unavailable" }),
    });
    if (!executable) return yield* new FoxCommandError({ reason: "unavailable" });

    // Legacy mem read opens the store read-write and creates it if missing.
    if (args[0] === "mem") {
      const storeExists = yield* fileSystem
        .exists(path.join(env.FOXDB_HOME, "fox.db"))
        .pipe(Effect.mapError(() => new FoxCommandError({ reason: "failed" })));
      if (!storeExists) return yield* new FoxCommandError({ reason: "unindexed" });
    }

    return yield* Effect.tryPromise({
      try: (signal) =>
        new Promise<string>((resolve, reject) => {
          NodeChildProcess.execFile(
            path.resolve(hostCwd, executable),
            args,
            {
              cwd,
              env,
              signal,
              timeout: 2_000,
              killSignal: "SIGKILL",
              maxBuffer: 64 * 1024,
              windowsHide: true,
            },
            (error, stdout, stderr) => {
              if (!error) return resolve(stdout);
              const reason =
                error.code === 2 && /(?:^|\n)\s*fox mem read\b/.test(stdout)
                  ? "unsupported"
                  : /project not indexed/i.test(stderr)
                    ? "unindexed"
                    : error.code === "ENOENT" || error.code === "EACCES"
                      ? "unavailable"
                      : "failed";
              reject(new FoxCommandError({ reason }));
            },
          );
        }),
      catch: (cause) =>
        isFoxCommandError(cause) ? cause : new FoxCommandError({ reason: "failed" }),
    });
  });

  return FoxRead.of({ read: makeRead(projects.getShell, run) });
});

export const layer = Layer.effect(FoxRead, make);
