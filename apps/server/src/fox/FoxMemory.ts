import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type MemoryChangeInput,
  type MemoryChangeResult,
  MemoryError,
  type MemoryListResult,
  type MemoryNote,
} from "@t3tools/contracts/memory";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import { ProjectStoreV2 } from "../orchestration-v2/ProjectStore.ts";
import { NO_AGENT } from "../pairing/FoxPerson.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as Foxdb from "../project/Foxdb.ts";

export const UNDELETE_WITHIN = "8 seconds";

interface Leaving {
  readonly folder: string;
}
const CHATS_PER_NOTE = 5;

const Exported = Schema.fromJsonString(
  Schema.Struct({
    handle: Schema.String,
    text: Schema.String,
    kind: Schema.String,
    scope: Schema.String,
    person: Schema.NullOr(Schema.Boolean),
    confirmed_at: Schema.NullOr(Schema.Number),
  }),
);
const decodeExported = Schema.decodeUnknownOption(Exported);

const REFUSALS: ReadonlyArray<readonly [text: RegExp, reason: MemoryError["reason"]]> = [
  [/requires a person at the CLI/u, "agent"],
  [/contains private data/u, "private"],
  [/memory saving is off/u, "off"],
  [/^usage:/u, "too-old"],
  [/unknown durable memory handle|belongs to another project/u, "not-found"],
];

const failed = (reason: MemoryError["reason"]) => new MemoryError({ reason });

/** The notes of fox-db, for the person in the app. An agent uses fox-db's own tool. */
export class FoxMemory extends Context.Service<
  FoxMemory,
  {
    readonly list: Effect.Effect<MemoryListResult, MemoryError>;
    readonly change: (input: MemoryChangeInput) => Effect.Effect<MemoryChangeResult, MemoryError>;
  }
>()("t3/fox/FoxMemory") {}

const make = Effect.gen(function* () {
  const runner = yield* ProcessRunner.ProcessRunner;
  const projects = yield* ProjectStoreV2;
  const sql = yield* SqlClient.SqlClient;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const storeHome = yield* Foxdb.makeStoreHome;
  const find = yield* Foxdb.makeExecutableFinder;
  const scope = yield* Effect.scope;
  /** Notes that wait to be deleted, with the folder that fox-db deletes them from. */
  const leaving = new Map<string, Leaving>();

  const run = Effect.fn("FoxMemory.run")(function* (cwd: string, args: ReadonlyArray<string>) {
    const command = yield* find("fox");
    if (command === undefined) return yield* failed("missing");
    const output = yield* runner
      .run({
        command,
        args: ["mem", ...args],
        cwd,
        env: { ...NO_AGENT, FOXDB_HOME: storeHome(), FOXDB_NO_DAEMON: "1" },
        timeout: "15 seconds",
        maxOutputBytes: 8 * 1024 * 1024,
      })
      .pipe(Effect.mapError(() => failed("failed")));
    if (output.code === 0) return output.stdout;
    const reason = REFUSALS.find(([text]) => text.test(output.stderr))?.[1] ?? "failed";
    yield* Effect.logWarning("fox mem failed", { verb: args[0], code: output.code, reason });
    return yield* failed(reason);
  });

  const folders = projects.list().pipe(
    Effect.mapError(() => failed("failed")),
    Effect.flatMap((rows) =>
      Effect.filter(
        rows,
        (row) => fs.exists(row.workspaceRoot).pipe(Effect.orElseSucceed(() => false)),
        { concurrency: 8 },
      ),
    ),
    Effect.map((rows) =>
      rows.map(({ projectId, workspaceRoot }) => ({ projectId, workspaceRoot })),
    ),
  );

  const chatsOf = Effect.gen(function* () {
    const rows = yield* sql<{ handle: string; threadId: ThreadId; title: string }>`
      SELECT shown.handle, shown.thread_id AS "threadId", thread.title
      FROM fox_shown_notes AS shown
      JOIN orchestration_v2_projection_threads AS thread ON thread.thread_id = shown.thread_id
      WHERE thread.deleted_at IS NULL
      ORDER BY shown.shown_at DESC
    `.pipe(Effect.mapError(() => failed("failed")));
    const byHandle = new Map<string, Array<{ threadId: ThreadId; title: string }>>();
    for (const { handle, threadId, title } of rows) {
      const chats = byHandle.get(handle) ?? [];
      if (chats.length < CHATS_PER_NOTE) chats.push({ threadId, title });
      byHandle.set(handle, chats);
    }
    return byHandle;
  });

  type Found = Omit<MemoryNote, "chats"> & { readonly folder: string };
  const read = Effect.gen(function* () {
    const command = yield* find("fox");
    if (command === undefined) return yield* failed("missing");
    const stored = yield* fs
      .exists(path.join(storeHome(), "fox.db"))
      .pipe(Effect.orElseSucceed(() => false));
    const found = new Map<string, Found>();
    if (!stored) return found;
    const known = yield* folders;
    const places: ReadonlyArray<{ projectId: ProjectId | null; workspaceRoot: string }> =
      known.length === 0 ? [{ projectId: null, workspaceRoot: stateDir }] : known;
    const answers = yield* Effect.forEach(
      places,
      ({ projectId, workspaceRoot }) =>
        Effect.all([
          run(workspaceRoot, ["export"]),
          run(workspaceRoot, ["list", "--archived"]),
        ]).pipe(Effect.map(([notes, archive]) => ({ projectId, workspaceRoot, notes, archive }))),
      { concurrency: 4 },
    );
    for (const { projectId, workspaceRoot, notes, archive } of answers) {
      const archived = new Set(
        Array.from(archive.matchAll(/^(g:[0-9a-f]+) /gmu), (match) => match[1]!),
      );
      for (const line of notes.split("\n")) {
        const note = decodeExported(line);
        if (Option.isNone(note) || found.has(note.value.handle)) continue;
        const { handle, text, kind, person, confirmed_at: at } = note.value;
        found.set(handle, {
          handle,
          text,
          kind,
          projectId: note.value.scope === "project" ? projectId : null,
          byPerson: person === true,
          savedAt: at === null ? null : DateTime.formatIso(DateTime.makeUnsafe(at * 1000)),
          archived: archived.has(handle),
          folder: workspaceRoot,
        });
      }
    }
    return found;
  });

  const finish = Effect.fn("FoxMemory.finish")(function* (handle: string, note: Leaving) {
    // Taken back, and perhaps deleted again since, which has its own wait.
    if (leaving.get(handle) !== note) return;
    yield* run(note.folder, ["delete", handle]).pipe(
      Effect.catch((error) =>
        Effect.logWarning("A deleted note is still there.", { reason: error.reason }),
      ),
    );
    leaving.delete(handle);
  });
  yield* Effect.addFinalizer(() =>
    Effect.forEach([...leaving], ([handle, note]) => finish(handle, note), {
      discard: true,
      concurrency: 1,
    }),
  );

  const folderOf = Effect.fn("FoxMemory.folderOf")(function* (handle: string) {
    const note = (yield* read).get(handle);
    return note === undefined ? yield* failed("not-found") : note.folder;
  });

  return FoxMemory.of({
    list: Effect.gen(function* () {
      const [found, chats] = yield* Effect.all([read, chatsOf], { concurrency: 2 });
      return {
        notes: [...found.values()]
          .filter(({ handle }) => !leaving.has(handle))
          .map(({ folder: _folder, ...note }) => ({
            ...note,
            chats: chats.get(note.handle) ?? [],
          })),
      };
    }),
    change: Effect.fn("FoxMemory.change")(function* (input) {
      switch (input._tag) {
        case "save": {
          const project = (yield* folders).find((row) => row.projectId === input.projectId);
          if (project === undefined) return yield* failed("not-found");
          const saved = yield* run(project.workspaceRoot, [
            "note",
            plainText(input.text),
            "--scope",
            input.scope,
          ]);
          const handle = /\bg:[0-9a-f]+\b/u.exec(saved)?.[0];
          return handle === undefined ? yield* failed("failed") : { handle };
        }
        case "edit":
          yield* run(yield* folderOf(input.handle), ["edit", input.handle, plainText(input.text)]);
          break;
        case "restore":
          yield* run(yield* folderOf(input.handle), ["restore", input.handle]);
          break;
        case "undelete":
          if (!leaving.delete(input.handle)) return yield* failed("not-found");
          break;
        case "delete": {
          const { handle } = input;
          if (leaving.has(handle)) break;
          const note: Leaving = { folder: yield* folderOf(handle) };
          leaving.set(handle, note);
          yield* Effect.sleep(UNDELETE_WITHIN).pipe(
            Effect.andThen(finish(handle, note)),
            Effect.forkIn(scope),
          );
          break;
        }
      }
      return { handle: input.handle };
    }),
  });
});

/** fox-db reads a word that starts with a dash as a flag, also when it is the note itself. */
const plainText = (text: string) => text.replace(/^[-\s]+/u, "");

export const layer = Layer.effect(FoxMemory, make);
