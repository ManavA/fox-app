import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";

import { threadRuntimeCanArchive } from "./models.ts";
import type { EnvironmentThreadShell } from "./shell.ts";

/** Whether an agent works in the project folder itself, so a new chat may need its own copy. */
export function createFolderTakenAtom(
  threadShellsForProjectRefsAtom: (
    refs: ReadonlyArray<ScopedProjectRef>,
  ) => Atom.Atom<ReadonlyArray<Pick<EnvironmentThreadShell, "worktreePath" | "runtime">>>,
) {
  return Atom.family((environmentId: EnvironmentId) =>
    Atom.family((projectId: ProjectId) => {
      const shells = threadShellsForProjectRefsAtom([{ environmentId, projectId }]);
      return Atom.make((get) =>
        get(shells).some(
          (thread) => thread.worktreePath === null && !threadRuntimeCanArchive(thread.runtime),
        ),
      );
    }),
  );
}
