import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  branchChangesStatusRevision,
  workingTreeStatusRevision,
} from "@t3tools/client-runtime/state/revisionedQuery";
import {
  threadChangedRepositories,
  threadGitRepositories,
} from "@t3tools/client-runtime/state/thread-repositories";
import { useState } from "react";
import { useQuietThreadProjection, useThreadCheckpointSummaries } from "../../state/entities";
import { filesystemEnvironment } from "../../state/filesystem";
import { useClientSettings } from "../../hooks/useSettings";
import {
  selectThreadBranchBaseRef,
  selectThreadDiffPanelSelection,
  selectThreadGitRepositoryPath,
  useDiffPanelSessionStore,
  useDiffPanelStore,
} from "../../diffPanelStore";
import { useEnvironmentQuery } from "../../state/query";
import { revisionedDiffPreview } from "../../state/review";
import { vcsEnvironment } from "../../state/vcs";
import { useChatChanges, useSupportsChatChanges } from "../home/useChatChanges";

export function useChangesFileCount({
  thread,
  cwd,
  project,
  worktreePath,
  workspaceRevision,
}: {
  readonly thread: ScopedThreadRef;
  readonly cwd: string | undefined;
  readonly project?: EnvironmentProject | null;
  readonly worktreePath?: string | null;
  readonly workspaceRevision: string | null;
}): number {
  const { environmentId } = thread;
  const defaultIgnoreWhitespace = useClientSettings((settings) => settings.diffIgnoreWhitespace);
  const ignoreWhitespace =
    useDiffPanelSessionStore((state) => state.ignoreWhitespace) ?? defaultIgnoreWhitespace;
  const selection = useDiffPanelStore((state) => selectThreadDiffPanelSelection(state, thread));
  const folderStatus = useEnvironmentQuery(
    cwd ? vcsEnvironment.status({ environmentId, input: { cwd } }) : null,
  );
  const repositoryPath = useDiffPanelStore((state) => selectThreadGitRepositoryPath(state, thread));
  const needsRepository =
    cwd !== undefined && (repositoryPath !== null || folderStatus.data?.isRepo === false);
  const projection = useQuietThreadProjection(needsRepository ? thread : null);
  const tracksFolders = needsRepository && (project?.trackedFolders?.length ?? 0) > 0;
  const folder = useEnvironmentQuery(
    tracksFolders && worktreePath
      ? filesystemEnvironment.taskFolder({ environmentId, input: { worktreePath } })
      : null,
  );
  const projectFolders = useEnvironmentQuery(
    tracksFolders && !worktreePath && project
      ? filesystemEnvironment.listFolders({ environmentId, input: { projectId: project.id } })
      : null,
  );
  const repositories = needsRepository
    ? threadGitRepositories({
        changed: projection ? threadChangedRepositories(projection.projection) : [],
        taskFolder: folder.data?.taskFolder ?? null,
        folders: projectFolders.data?.folders ?? null,
        threadCwd: cwd ?? null,
      })
    : [];
  const repository =
    repositories.find((candidate) => candidate.repositoryPath === repositoryPath) ??
    (folderStatus.data?.isRepo === false ? repositories[0] : undefined);
  const repositoryCwd = repository?.cwd ?? cwd;
  const repositoryStatus = useEnvironmentQuery(
    repository?.cwd && repository.cwd !== cwd
      ? vcsEnvironment.status({ environmentId, input: { cwd: repository.cwd } })
      : null,
  );
  const status =
    repository?.cwd && repository.cwd !== cwd ? repositoryStatus.data : folderStatus.data;
  const scope = selection.kind === "unstaged" ? "working-tree" : "branch-range";
  const revision =
    scope === "working-tree"
      ? workingTreeStatusRevision(status)
      : branchChangesStatusRevision(status);
  const commitSha = selection.kind === "commit" ? selection.sha : null;
  const rememberedBaseRef = useDiffPanelStore((state) => selectThreadBranchBaseRef(state, thread));
  const baseRef =
    selection.kind === "branch" || selection.kind === "commit"
      ? selection.baseRef
      : selection.kind === "latest-turn"
        ? rememberedBaseRef
        : null;
  const summaries = useThreadCheckpointSummaries(thread);
  const supportsChat = useSupportsChatChanges(thread);
  const showsChat = selection.kind === "chat" && supportsChat;
  const chatChanges = useChatChanges({
    threadRef: thread,
    enabled: showsChat && cwd !== undefined,
    patch: false,
    ignoreWhitespace,
    revision: workspaceRevision,
  });
  const showsCheckpoint =
    selection.kind === "turn" ||
    selection.kind === "tool-call" ||
    (selection.kind === "latest-turn" && summaries.length > 0) ||
    (folderStatus.data?.isRepo === false &&
      repository === undefined &&
      summaries.some(({ repositories }) => repositories !== undefined));
  const preview = useEnvironmentQuery(
    cwd &&
      repositoryCwd &&
      (status?.isRepo || repository) &&
      (repositoryPath === null ||
        repository !== undefined ||
        (!folder.isPending && !projectFolders.isPending)) &&
      !showsCheckpoint &&
      !showsChat
      ? revisionedDiffPreview(
          environmentId,
          {
            cwd: repositoryCwd,
            ...(baseRef ? { baseRef } : {}),
            ...(commitSha ? { commitSha } : { sourceKind: scope }),
            ignoreWhitespace,
            metadataOnly: true,
          },
          workspaceRevision,
          commitSha ? undefined : revision,
        )
      : null,
  );
  const counted = showsChat ? chatChanges : preview;
  const count = showsChat
    ? chatChanges.data?.files.length
    : preview.data?.sources.find((source) => source.kind === (commitSha ? "commit" : scope))?.files
        ?.length;
  const subject = `${scopedThreadKey(thread)} ${selection.kind} ${repositoryCwd ?? ""}`;
  const [last, setLast] = useState({ subject, count: 0 });
  if (count !== undefined && (last.subject !== subject || last.count !== count)) {
    setLast({ subject, count });
  }
  // Each step of a run starts a new count, which would blink the button away.
  return count ?? (counted.isPending && last.subject === subject ? last.count : 0);
}
