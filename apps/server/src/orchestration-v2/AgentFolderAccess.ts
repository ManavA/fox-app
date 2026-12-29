import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type { TaskFolder } from "@t3tools/contracts/workspaceFolders";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import { readGitText } from "../vcs/agentFiles.ts";
import { isWithinRoot } from "../workspace/KnownWorkspaces.ts";
import { parseGitmodulesPaths } from "../workspace/WorkspaceFolders.ts";

export interface AgentFolderAccessShape {
  /** Records the access a session gets to its folders, before it starts. */
  readonly note: (
    folders: ReadonlyArray<string>,
    mode: RuntimeMode,
    threadId: string,
  ) => Effect.Effect<void, SqlError.SqlError>;
  /** The folders sessions of the chat worked in since Fox started. */
  readonly foldersOf: (threadId: string) => Effect.Effect<ReadonlyArray<string>>;
  /**
   * Whether every session that could ever write in these folders had full access. A stopped one
   * can leave programs behind, so one limited session makes this false for good.
   */
  readonly alwaysFull: (folders: ReadonlyArray<string>) => Effect.Effect<boolean>;
}

/** Without a record every folder counts as one a limited agent worked in. */
export const AgentFolderAccess = Context.Reference<AgentFolderAccessShape>(
  "t3/orchestration-v2/AgentFolderAccess",
  {
    defaultValue: () => ({
      note: () => Effect.void,
      foldersOf: () => Effect.succeed([]),
      alwaysFull: () => Effect.succeed(false),
    }),
  },
);

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const noted = new Set<string>();
  const byThread = new Map<string, Set<string>>();
  const realPath = (folder: string) =>
    fileSystem.realPath(folder).pipe(Effect.orElseSucceed(() => path.resolve(folder)));

  const note = Effect.fn("AgentFolderAccess.note")(function* (
    folders: ReadonlyArray<string>,
    mode: RuntimeMode,
    threadId: string,
  ) {
    const limited = mode === "full-access" ? 0 : 1;
    for (const given of folders) {
      const folder = yield* realPath(given);
      byThread.set(threadId, (byThread.get(threadId) ?? new Set()).add(folder));
      const key = `${limited}:${folder}`;
      if (noted.has(key)) continue;
      yield* sql`
        INSERT INTO agent_folder_access (folder, limited) VALUES (${folder}, ${limited})
        ON CONFLICT (folder) DO UPDATE SET limited = MAX(limited, excluded.limited)
      `;
      noted.add(key);
    }
  });

  const alwaysFull = Effect.fn("AgentFolderAccess.alwaysFull")(
    function* (folders: ReadonlyArray<string>) {
      const rows = yield* sql<{ readonly folder: string; readonly limited: number }>`
        SELECT folder, limited FROM agent_folder_access
      `;
      for (const given of folders) {
        // Records from before this table hold paths as threads name them.
        const names = [path.resolve(given), yield* realPath(given)];
        const near = rows.filter((row) =>
          names.some(
            (name) => isWithinRoot(path, name, row.folder) || isWithinRoot(path, row.folder, name),
          ),
        );
        if (near.length === 0 || near.some((row) => row.limited !== 0)) return false;
      }
      return folders.length > 0;
    },
    Effect.catch((cause) =>
      Effect.logWarning("Agents' access to a folder could not be read", { cause }).pipe(
        Effect.as(false),
      ),
    ),
  );

  const foldersOf = (threadId: string) => Effect.sync(() => [...(byThread.get(threadId) ?? [])]);

  return { note, foldersOf, alwaysFull } satisfies AgentFolderAccessShape;
});

export const layer = Layer.effect(AgentFolderAccess, make);

/** The folders a rewind of a worktree writes in. */
export const rewindFolders = (
  worktreePath: string,
  taskFolder: Pick<TaskFolder, "repositories"> | null,
) => [
  ...new Set([
    worktreePath,
    ...(taskFolder?.repositories ?? []).map((repository) => repository.worktreePath),
  ]),
];

/** The submodules a rewind would leave as they are, for the question before it. */
export const submodulesARewindLeaves = Effect.fn("AgentFolderAccess.submodulesARewindLeaves")(
  function* (worktreePath: string, taskFolder: Pick<TaskFolder, "repositories"> | null) {
    const access = yield* AgentFolderAccess;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const folders = rewindFolders(worktreePath, taskFolder);
    if (yield* access.alwaysFull(folders)) return [];
    const found = yield* Effect.forEach(folders, (folder) =>
      readGitText(path.join(folder, ".gitmodules")).pipe(
        Effect.orElseSucceed(() => ""),
        Effect.flatMap((text) =>
          Effect.filter([...new Set(parseGitmodulesPaths(text))].slice(0, 32), (submodule) =>
            fileSystem
              .exists(path.join(folder, submodule, ".git"))
              .pipe(Effect.orElseSucceed(() => false)),
          ),
        ),
      ),
    );
    return found.flat();
  },
);
