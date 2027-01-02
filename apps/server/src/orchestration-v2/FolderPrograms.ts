import {
  AgentProgram,
  type AgentProgramRef,
  type AgentProgramsAnswer,
} from "@t3tools/contracts/agentPrograms";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as AgentPrograms from "../process/agentPrograms.ts";
import { isWithinRoot } from "../workspace/KnownWorkspaces.ts";
import { AgentFolderAccess } from "./AgentFolderAccess.ts";

const CHECK_EVERY = "250 millis";
/** Rounds between SIGTERM and SIGKILL, and until Fox asks about a program nobody has seen yet. */
const GRACE_ROUNDS = 8;
/** Then a program that cannot be ended is named again. */
const LAST_ROUND = GRACE_ROUNDS + 12;
/** A program can start another one and end while the list is read, so one empty list is not enough. */
const EMPTY_LISTS = 2;

export function describeBusyCheckout(titles: ReadonlyArray<string>): string {
  const quoted = titles.map((title) => `'${title}'`);
  const names =
    quoted.length <= 2
      ? quoted.join(" and ")
      : `${quoted.slice(0, 2).join(", ")} and ${quoted.length - 2} more`;
  return `${names} ${quoted.length === 1 ? "is" : "are"} still working in this checkout. Wait for ${quoted.length === 1 ? "it" : "them"} to finish, or use a worktree for a separate branch.`;
}

/** Programs of agents still run for the folder, so nothing was written there. */
export class FolderProgramsRunningError extends Schema.TaggedError<FolderProgramsRunningError>()(
  "FolderProgramsRunningError",
  {
    /** Empty when Fox cannot see which programs run. */
    programs: Schema.Array(AgentProgram),
    /** Chats whose agent works there now, and could start a program at any moment. */
    chats: Schema.optional(Schema.Array(Schema.String)),
  },
) {
  override get message() {
    if (this.chats !== undefined) return describeBusyCheckout(this.chats);
    return this.programs.length === 0
      ? "Fox cannot see which programs of agents still run in this folder."
      : `These programs still run and can change this folder: ${this.programs.map(({ name }) => name).join(", ")}.`;
  }
}

export interface FolderProgramsShape {
  /** What an undo in these folders would have to stop, for the question before it. */
  readonly running: (folders: ReadonlyArray<string>) => Effect.Effect<ReadonlyArray<AgentProgram>>;
  /**
   * Before Fox writes files in the folders: fails while an agent works there or while a program of
   * an agent still runs for them. Ends only programs that `answer` names, so that the person saw
   * each one, and returns once they are gone. Never fails where every agent had full access.
   */
  readonly prepare: (
    folders: ReadonlyArray<string>,
    options?: {
      readonly answer?: AgentProgramsAnswer | undefined;
      /** The chat Fox writes the files for, which may be working itself. */
      readonly threadId?: string | undefined;
    },
  ) => Effect.Effect<void, FolderProgramsRunningError>;
}

export const FolderPrograms = Context.Reference<FolderProgramsShape>(
  "t3/orchestration-v2/FolderPrograms",
  {
    defaultValue: () => ({ running: () => Effect.succeed([]), prepare: () => Effect.void }),
  },
);

/** A program with the launchers that end with it. */
const withLaunchers = (program: AgentProgram): ReadonlyArray<AgentProgramRef> => [
  program,
  ...(program.launchers ?? []),
];

interface Chat {
  readonly threadId: string;
  readonly title: string;
  readonly worktreePath: string | null;
  readonly projectFolder: string | null;
}

export const makeWithReader = Effect.fn("FolderPrograms.makeWithReader")(function* (
  reader: AgentPrograms.AgentProgramsReader,
) {
  const access = yield* AgentFolderAccess;
  const sql = yield* SqlClient.SqlClient;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const realPath = (folder: string) =>
    fileSystem.realPath(folder).pipe(Effect.orElseSucceed(() => path.resolve(folder)));
  const overlap = (one: string, other: string) =>
    isWithinRoot(path, one, other) || isWithinRoot(path, other, one);

  const chatColumns = sql`
    thread.thread_id AS "threadId", thread.title,
    CASE WHEN json_valid(thread.payload_json)
      THEN json_extract(thread.payload_json, '$.worktreePath') END AS "worktreePath",
    project.workspace_root AS "projectFolder"
    FROM orchestration_v2_projection_threads AS thread
    LEFT JOIN projection_projects AS project ON project.project_id = thread.project_id
  `;

  /** The chats whose agent works in one of the folders, above it or below it. */
  const worksIn = Effect.fnUntraced(function* (
    chats: ReadonlyArray<Chat>,
    folders: ReadonlyArray<string>,
  ) {
    const real = yield* Effect.forEach(folders, realPath);
    return yield* Effect.filter(
      chats,
      Effect.fnUntraced(function* ({ threadId, worktreePath, projectFolder }) {
        const own = worktreePath ?? projectFolder;
        const home = own === null ? null : yield* realPath(own);
        const roots = new Set([
          ...(home === null ? [] : [home]),
          ...(yield* access.foldersOf(threadId)),
        ]);
        return real.some((folder) => {
          // A worktree inside the folder is a checkout of its own, which Fox does not write in.
          const apart =
            worktreePath !== null &&
            home !== null &&
            home !== folder &&
            isWithinRoot(path, home, folder);
          return [...roots].some(
            (root) => overlap(root, folder) && !(apart && isWithinRoot(path, root, home)),
          );
        });
      }),
    );
  });

  const workingChats = Effect.fn("FolderPrograms.workingChats")(function* (
    folders: ReadonlyArray<string>,
    except: string | undefined,
  ) {
    const rows = yield* sql<Chat>`
      SELECT ${chatColumns} WHERE thread.thread_id IN (
        SELECT run.thread_id FROM orchestration_v2_projection_runs AS run
        WHERE run.status IN ('preparing', 'starting', 'running', 'waiting')
      )
    `;
    return yield* worksIn(
      rows.filter(({ threadId }) => threadId !== except),
      folders,
    );
    // Without an answer nothing may be written, so this must not read as "none".
  }, Effect.orDie);

  /** Undefined when Fox cannot look. */
  const look = Effect.fn("FolderPrograms.look")(
    function* (folders: ReadonlyArray<string>) {
      const programs = yield* reader.list;
      if (programs === undefined || programs.length === 0) return programs && [];
      const threadIds = [...new Set(programs.map(({ threadId }) => threadId))];
      const chats = yield* worksIn(
        yield* sql<Chat>`SELECT ${chatColumns} WHERE ${sql.in("thread.thread_id", threadIds)}`,
        folders,
      );
      const titles = new Map(chats.map(({ threadId, title }) => [threadId, title]));
      return programs.flatMap(({ threadId, ...program }): ReadonlyArray<AgentProgram> => {
        const chat = titles.get(threadId);
        return chat === undefined ? [] : [{ ...program, chat }];
      });
    },
    Effect.catch((cause) =>
      Effect.logWarning("Could not tell whose programs run", { cause }).pipe(Effect.as(undefined)),
    ),
  );

  const running: FolderProgramsShape["running"] = Effect.fn("FolderPrograms.running")(
    function* (folders) {
      return (yield* look(folders)) ?? [];
    },
  );

  const prepare: FolderProgramsShape["prepare"] = Effect.fn("FolderPrograms.prepare")(function* (
    folders,
    { answer, threadId } = {},
  ) {
    const free = yield* access.alwaysFull(folders);
    // Nothing to ask where every agent may do anything; what the person agreed to stop still ends.
    if (free && !(answer && "stop" in answer && answer.stop.length > 0)) return;
    const working = free ? [] : yield* workingChats(folders, threadId);
    if (working.length > 0) {
      return yield* new FolderProgramsRunningError({
        programs: [],
        chats: working.map(({ title }) => title),
      });
    }
    const agreed = new Set(answer && "stop" in answer ? answer.stop.map(AgentPrograms.keyOf) : []);
    const asked = new Set<string>();
    let empty = 0;
    for (let round = 0; ; round++) {
      const found = yield* look(folders);
      if (found === undefined) {
        if (free) return;
        if (answer && "withoutLook" in answer) return;
        return yield* new FolderProgramsRunningError({ programs: [] });
      }
      if (found.length === 0) {
        empty++;
        if (empty === EMPTY_LISTS) return;
        continue;
      }
      empty = 0;
      const targets = found
        .flatMap(withLaunchers)
        .filter((program) => agreed.has(AgentPrograms.keyOf(program)));
      // What a stopped program was waiting for often ends by itself; the rest needs a question.
      const lastRound = targets.length > 0 ? LAST_ROUND : asked.size > 0 ? GRACE_ROUNDS : round - 1;
      if (free && (targets.length === 0 || round > lastRound)) return;
      if (round > lastRound) return yield* new FolderProgramsRunningError({ programs: found });
      if (round === 0) {
        yield* Effect.logInfo("Stopping programs of agents before files are written", {
          pids: targets.map(({ pid }) => pid),
        });
      }
      for (const target of targets) {
        if (round >= GRACE_ROUNDS) yield* reader.signal(target, "SIGKILL");
        else if (!asked.has(AgentPrograms.keyOf(target))) yield* reader.signal(target, "SIGTERM");
        asked.add(AgentPrograms.keyOf(target));
      }
      yield* Effect.sleep(CHECK_EVERY);
    }
  });

  return { running, prepare } satisfies FolderProgramsShape;
});

export const layer = Layer.effect(
  FolderPrograms,
  Effect.gen(function* () {
    return yield* makeWithReader(yield* AgentPrograms.make);
  }),
);
