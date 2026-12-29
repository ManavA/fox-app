import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import {
  type FolderProgram,
  makeScan,
  type ScanFolderPrograms,
} from "../process/folderPrograms.ts";
import { isWithinRoot } from "../workspace/KnownWorkspaces.ts";
import { AgentFolderAccess } from "./AgentFolderAccess.ts";

const CHECK_EVERY = "250 millis";
/** Rounds between SIGTERM and SIGKILL, and until a program that cannot be ended is named. */
const GRACE_ROUNDS = 8;
const LAST_ROUND = GRACE_ROUNDS + 12;
/** A program can start another one and end while the list is read, so one empty list is not enough. */
const EMPTY_LISTS = 2;
const MAX_NAMES = 5;

export function describeBusyCheckout(titles: ReadonlyArray<string>): string {
  const quoted = titles.map((title) => `'${title}'`);
  const names =
    quoted.length <= 2
      ? quoted.join(" and ")
      : `${quoted.slice(0, 2).join(", ")} and ${quoted.length - 2} more`;
  return `${names} ${quoted.length === 1 ? "is" : "are"} still working in this checkout. Wait for ${quoted.length === 1 ? "it" : "them"} to finish, or use a worktree for a separate branch.`;
}

/** Programs still run that can change the folder, so nothing may be written there. */
export class FolderProgramsRunningError extends Schema.TaggedError<FolderProgramsRunningError>()(
  "FolderProgramsRunningError",
  {
    /** Empty when this computer cannot tell what runs. */
    programs: Schema.Array(Schema.String),
    /** Chats whose agent works there now, and could start a program at any moment. */
    chats: Schema.optional(Schema.Array(Schema.String)),
  },
) {
  override get message() {
    if (this.chats !== undefined) return describeBusyCheckout(this.chats);
    return this.programs.length === 0
      ? "Fox cannot tell which programs of agents still run in this folder."
      : `These programs still run and can change this folder: ${this.programs.join(", ")}.`;
  }
}

export interface FolderProgramsShape {
  /** What an undo in these folders would stop, for the question before it. */
  readonly running: (folders: ReadonlyArray<string>) => Effect.Effect<ReadonlyArray<string>>;
  /**
   * Before Fox moves a checkout: fails when an agent works there or, unless `stop` says the
   * person agreed to end them, when a program of an agent still runs that can write there.
   */
  readonly prepare: (
    folders: ReadonlyArray<string>,
    options: { readonly stop: boolean },
  ) => Effect.Effect<void, FolderProgramsRunningError>;
  /**
   * Ends the programs of agents that can write in these folders and returns once they are gone.
   * `all` also ends those that only may be an agent's, after the person said so.
   */
  readonly end: (
    folders: ReadonlyArray<string>,
    options: { readonly all: boolean },
  ) => Effect.Effect<void, FolderProgramsRunningError>;
}

export const FolderPrograms = Context.Reference<FolderProgramsShape>(
  "t3/orchestration-v2/FolderPrograms",
  {
    defaultValue: () => ({
      running: () => Effect.succeed([]),
      prepare: () => Effect.void,
      end: () => Effect.void,
    }),
  },
);

const namesOf = (programs: ReadonlyArray<FolderProgram>) =>
  [...new Set(programs.filter(({ hasChild }) => !hasChild).map(({ name }) => name))].slice(
    0,
    MAX_NAMES,
  );

const signal = (pid: number, name: "SIGTERM" | "SIGKILL") =>
  Effect.sync(() => {
    try {
      process.kill(pid, name);
    } catch {
      // It ended meanwhile, or belongs to another user.
    }
  });

export const makeWithScan = Effect.fn("FolderPrograms.makeWithScan")(function* (
  scan: ScanFolderPrograms,
  workingChats: (folders: ReadonlyArray<string>) => Effect.Effect<ReadonlyArray<string>> = () =>
    Effect.succeed([]),
) {
  const access = yield* AgentFolderAccess;

  const running = Effect.fn("FolderPrograms.running")(function* (folders: ReadonlyArray<string>) {
    if (yield* access.alwaysFull(folders)) return [];
    return namesOf((yield* scan(folders)) ?? []);
  });

  const end = Effect.fn("FolderPrograms.end")(function* (
    folders: ReadonlyArray<string>,
    { all }: { readonly all: boolean },
  ) {
    if (yield* access.alwaysFull(folders)) return;
    const asked = new Set<string>();
    let empty = 0;
    for (let round = 0; ; round++) {
      const found = yield* scan(folders);
      if (found?.length === 0) {
        empty++;
        if (empty === EMPTY_LISTS) return;
        continue;
      }
      empty = 0;
      const targets = (found ?? []).filter(({ certain }) => all || certain);
      if (targets.length === 0 || round > LAST_ROUND) {
        return yield* new FolderProgramsRunningError({ programs: namesOf(found ?? []) });
      }
      if (round === 0) {
        yield* Effect.logInfo("Stopping programs of agents before files are written", {
          pids: targets.map(({ pid }) => pid),
        });
      }
      for (const { pid, startedAt } of targets) {
        const key = `${pid}:${startedAt}`;
        if (round >= GRACE_ROUNDS) yield* signal(pid, "SIGKILL");
        else if (!asked.has(key)) yield* signal(pid, "SIGTERM");
        asked.add(key);
      }
      yield* Effect.sleep(CHECK_EVERY);
    }
  });

  const prepare = Effect.fn("FolderPrograms.prepare")(function* (
    folders: ReadonlyArray<string>,
    { stop }: { readonly stop: boolean },
  ) {
    if (yield* access.alwaysFull(folders)) return;
    const chats = yield* workingChats(folders);
    if (chats.length > 0) {
      return yield* new FolderProgramsRunningError({ programs: [], chats });
    }
    if (stop) return yield* end(folders, { all: true });
    for (let empty = 0; empty < EMPTY_LISTS; empty++) {
      const found = yield* scan(folders);
      if (found?.length !== 0) {
        return yield* new FolderProgramsRunningError({ programs: namesOf(found ?? []) });
      }
    }
  });

  return { running, prepare, end } satisfies FolderProgramsShape;
});

const makeWorkingChats = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const realPath = (folder: string) =>
    fileSystem.realPath(folder).pipe(Effect.orElseSucceed(() => path.resolve(folder)));
  return Effect.fn("FolderPrograms.workingChats")(function* (folders: ReadonlyArray<string>) {
    const rows = yield* sql<{ readonly title: string; readonly folder: string | null }>`
      SELECT DISTINCT thread.thread_id, thread.title, COALESCE(
        CASE WHEN json_valid(thread.payload_json)
          THEN json_extract(thread.payload_json, '$.worktreePath') END,
        project.workspace_root
      ) AS folder
      FROM orchestration_v2_projection_runs AS run
      JOIN orchestration_v2_projection_threads AS thread ON thread.thread_id = run.thread_id
      LEFT JOIN projection_projects AS project ON project.project_id = thread.project_id
      WHERE run.status IN ('preparing', 'starting', 'running', 'waiting')
    `;
    const real = yield* Effect.forEach(folders, realPath);
    const working = yield* Effect.filter(rows, ({ folder }) =>
      folder === null
        ? Effect.succeed(true)
        : Effect.map(realPath(folder), (at) =>
            real.some((name) => isWithinRoot(path, name, at) || isWithinRoot(path, at, name)),
          ),
    );
    return working.map(({ title }) => title);
    // Without an answer nothing may be written, so this must not read as "none".
  }, Effect.orDie);
});

export const layer = Layer.effect(
  FolderPrograms,
  Effect.gen(function* () {
    return yield* makeWithScan(yield* makeScan, yield* makeWorkingChats);
  }),
);
