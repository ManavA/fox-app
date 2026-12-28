import { foxCheckoutThreads } from "@t3tools/client-runtime/state/fox";
import { sideThreadKindOf } from "@t3tools/client-runtime/side-thread";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/shell";
import type { FoxRadarResult } from "@t3tools/contracts/fox";

import { useProjects, useQuietThreadShells } from "../../state/entities";
import type { FoxWorkspace } from "./foxWorkspace";

type Checkouts = ReadonlyArray<
  Pick<FoxRadarResult["checkouts"][number], "name" | "worktree" | "current">
>;

/** Finds the threads that work in a checkout of the answer, by the checkout's name. */
export function useFoxCheckoutThreads(
  workspace: FoxWorkspace,
  checkouts: Checkouts,
  includeCurrent = false,
) {
  const { environmentId } = workspace.threadRef;
  const projects = useProjects();
  const shells = useQuietThreadShells();
  const roots = new Map(
    projects
      .filter((project) => project.environmentId === environmentId)
      .map((project) => [project.id, project.workspaceRoot]),
  );
  const threads = shells.flatMap((shell) => {
    const folder = shell.worktreePath ?? roots.get(shell.projectId);
    return shell.environmentId !== environmentId ||
      (!includeCurrent && shell.id === workspace.threadId) ||
      shell.archivedAt !== null ||
      sideThreadKindOf(shell) !== null ||
      folder === undefined
      ? []
      : [
          {
            id: shell.id,
            title: shell.title,
            folder,
            active: threadRuntimeIsActive(shell.runtime),
            running: shell.runtime?.status === "running" && shell.runtime.activeRunId !== null,
            settled: shell.settledAt !== null,
            updatedAt: Date.parse(shell.updatedAt),
          },
        ];
  });
  return new Map(
    checkouts.map((checkout) => [
      checkout.name,
      foxCheckoutThreads({
        checkout,
        checkouts,
        cwd: workspace.worktreePath ?? workspace.project.workspaceRoot,
        workspaceRoot: workspace.project.workspaceRoot,
        gitRoot: workspace.project.gitRoot,
        threads,
      }),
    ]),
  );
}
