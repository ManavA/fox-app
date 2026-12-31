import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";

import { useEnvironmentQuery } from "../../state/query";
import { folderShareAtom, supportsResultHomeAtom } from "./resultHome";

/**
 * Where a new chat works when its project folder is taken: in its own copy, unless the person chose.
 * Any new worktree on the folder's present branch starts with the files as they are.
 */
export function useCopyStart(input: {
  readonly draft: {
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId;
    readonly envMode: "local" | "worktree";
    readonly worktreePath: string | null;
    readonly branch: string | null;
    readonly startFromOrigin?: boolean;
    readonly workspaceExplicit?: true;
  } | null;
  readonly enabled: boolean;
  /** The lasting switch in Settings. */
  readonly secondChatOwnCopy: boolean;
  readonly currentBranch: string | null;
  readonly cwd: string | null;
}) {
  const { draft, currentBranch } = input;
  const supported = useAtomValue(
    supportsResultHomeAtom(draft?.environmentId ?? ("" as EnvironmentId)),
  );
  const applies =
    supported &&
    input.enabled &&
    input.cwd !== null &&
    draft !== null &&
    draft.worktreePath === null &&
    currentBranch !== null;
  const folder = useEnvironmentQuery(
    applies
      ? folderShareAtom(JSON.stringify([draft.environmentId, draft.projectId, input.cwd]))
      : null,
  ).data;
  if (!applies || folder === null || !folder.repository) {
    return { ownCopy: false, includeChanges: false, changedFiles: 0 };
  }
  const onPresentBranch = draft.branch === null || draft.branch === currentBranch;
  const ownCopy =
    input.secondChatOwnCopy &&
    draft.workspaceExplicit !== true &&
    folder.workingChats > 0 &&
    onPresentBranch;
  return {
    ownCopy,
    includeChanges:
      ownCopy ||
      (draft.envMode === "worktree" && onPresentBranch && draft.startFromOrigin !== true),
    changedFiles: folder.changedFiles,
  };
}
