import { useAtomValue } from "@effect/atom-react";
import { serverEnvironment } from "../../state/server";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useGT } from "gt-react";
import { ChevronRightIcon, InfoIcon } from "lucide-react";
import { createPortal } from "react-dom";
import { filesystemEnvironment } from "../../state/filesystem";
import { useEnvironmentQuery } from "../../state/query";
import { useProject } from "../../state/entities";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { PortalContainerContext, usePortalContainer } from "../ui/portal-container";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { ScrollArea } from "../ui/scroll-area";
import GitActionsControl from "../GitActionsControl";
import { ClashLine } from "../fox/CollisionRows";
import { useWorkspaceRightPanel } from "./ChatRightPanelContext";
import { ThreadAutomationsPanel } from "./ThreadAutomationsPanel";
import { ThreadDetailsMachineLoad } from "./ThreadDetailsMachineLoad";
import { ThreadDetailsTasks } from "./ThreadDetailsTasks";
import { ThreadDetailsCost } from "./ThreadDetailsCost";
import {
  ThreadDetailsContext,
  ThreadDetailsUsage,
  type ThreadDetailsUsageInput,
} from "./ThreadDetailsUsage";
import { ThreadRelationshipsPanel } from "./ThreadRelationshipsControl";
import { SwarmPlaces } from "./SwarmPlaces";
import { ThreadRepositorySections } from "./ThreadRepositorySections";
import { ThreadServersPanel } from "./ThreadServersPanel";
import type { TaskListPlan } from "../../session-logic";

interface ThreadDetailsPanelProps {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  projectId: ProjectId;
  worktreePath: string | null;
  gitCwd: string | null;
  workspaceMutationId: string | null;
  isGitRepo: boolean;
  usage: ThreadDetailsUsageInput;
  taskList: TaskListPlan | null;
  expanded: boolean;
  onToggle: () => void;
}

function ThreadDetailsRows(props: ThreadDetailsPanelProps) {
  const { environmentId, threadId, projectId, worktreePath, gitCwd } = props;
  const project = useProject(scopeProjectRef(environmentId, projectId));
  const scratchRoot = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.scratchWorkspaceRoot ?? null,
  );
  const projectHasCheckout = project && !isScratchProject(project, scratchRoot);
  const tracksFolders = (project?.trackedFolders?.length ?? 0) > 0;
  const taskFolderQuery = useEnvironmentQuery(
    worktreePath === null
      ? null
      : filesystemEnvironment.taskFolder({
          environmentId,
          input: { worktreePath },
        }),
  );
  const taskFolder = taskFolderQuery.data?.taskFolder ?? null;
  const folderIsRepo = props.isGitRepo && taskFolder?.projectIsWorktree !== false;

  return (
    <div className="min-w-0 divide-y divide-border/60">
      {projectHasCheckout && gitCwd && (folderIsRepo || (!tracksFolders && taskFolder === null)) ? (
        <GitActionsControl
          gitCwd={gitCwd}
          name={project.title}
          activeThreadRef={scopeThreadRef(environmentId, threadId)}
          showChanges={false}
          workspaceMutationId={props.workspaceMutationId}
        />
      ) : null}
      <ClashLine environmentId={environmentId} threadId={threadId} />
      {gitCwd && project && (folderIsRepo || tracksFolders || worktreePath !== null) ? (
        <ThreadRepositorySections
          environmentId={environmentId}
          threadId={threadId}
          projectId={projectId}
          isServerThread
          threadCwd={gitCwd}
          taskFolder={taskFolder}
          reachesTracked={worktreePath === null ? tracksFolders : taskFolder !== null}
          onTaskFolderChange={taskFolderQuery.refresh}
          explainsEmpty={!folderIsRepo}
          showActions
        />
      ) : null}
      <ThreadServersPanel environmentId={environmentId} threadId={threadId} />
      <ThreadAutomationsPanel environmentId={environmentId} threadId={threadId} />
      <SwarmPlaces environmentId={environmentId} threadId={threadId} />
      <ThreadRelationshipsPanel
        environmentId={environmentId}
        threadId={threadId}
        showLineage
        showSideChats
      />
      {props.taskList ? <ThreadDetailsTasks plan={props.taskList} compact={false} /> : null}
      <ThreadDetailsCost threadRef={scopeThreadRef(environmentId, threadId)} />
      <ThreadDetailsUsage {...props.usage} environmentId={environmentId} cwd={gitCwd} />
      {props.usage.contextWindow ? (
        <ThreadDetailsContext usage={props.usage.contextWindow} />
      ) : null}
      <ThreadDetailsMachineLoad environmentId={environmentId} />
    </div>
  );
}

export function ThreadDetailsPanel(props: ThreadDetailsPanelProps) {
  const gt = useGT();
  const panel = useWorkspaceRightPanel();
  const portalContainer = usePortalContainer();
  const label = gt`Chat details`;
  if (panel?.detailsInPanel !== true) {
    return (
      <div
        {...workspaceAreaProps("details", 3, label)}
        className="chat-content-lane -mt-2"
        data-calm=""
        data-thread-details-card
        data-thread-details-panel="timeline"
      >
        <button
          type="button"
          aria-expanded={props.expanded}
          onClick={props.onToggle}
          data-calm-reveal=""
          className="flex min-h-7 items-center gap-1 rounded px-1.5 text-xs text-muted-foreground hover:text-foreground focus-visible:outline-ring"
        >
          <ChevronRightIcon
            className={props.expanded ? "size-3 rotate-90" : "size-3"}
            aria-hidden
          />
          {label}
        </button>
        {props.expanded && <ThreadDetailsRows {...props} />}
      </div>
    );
  }
  const { detailsButtonMount, detailsMount, detailsExpanded } = panel;
  return (
    <>
      {detailsButtonMount &&
        createPortal(
          <SharedTooltipTrigger
            label={label}
            side="bottom"
            render={
              <Button
                size="xs"
                variant="ghost-muted"
                aria-label={label}
                aria-expanded={detailsExpanded}
                onClick={panel.toggleDetails}
              />
            }
          >
            <InfoIcon aria-hidden />
            <span className="hidden @md:inline">{label}</span>
          </SharedTooltipTrigger>,
          detailsButtonMount,
        )}
      {detailsMount &&
        detailsExpanded &&
        createPortal(
          <PortalContainerContext value={panel.sheet ? detailsMount : portalContainer}>
            <div
              {...workspaceAreaProps("details", 3, label)}
              className="min-w-0 border-b px-1"
              data-thread-details-card
              data-thread-details-panel="docked"
            >
              <ScrollArea className="max-h-[40dvh]" scrollFade>
                <ThreadDetailsRows {...props} />
              </ScrollArea>
            </div>
          </PortalContainerContext>,
          detailsMount,
        )}
    </>
  );
}
