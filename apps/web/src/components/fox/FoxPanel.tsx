import { FOX_VIEWS, type FoxView } from "@t3tools/client-runtime/state/fox";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { msg, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { foxScrollPosition, useFoxPanelSelection, useFoxPanelStore } from "../../foxPanelStore";
import { lazyPanel } from "../../lib/lazyPanel";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { FoxCodeView } from "./FoxCodeView";
import { foxdbDiagnostics } from "../../state/projects";
import { FoxdbUpdateNotice } from "./FoxdbInstallation";
import { FoxProblem } from "./FoxNotice";
import { FoxMemoryView, type FoxMemoryPlace } from "./FoxMemoryView";
import { FoxReadyView } from "./FoxReadyView";
import type { FoxWorkspace } from "./foxWorkspace";
import { useFoxQuery } from "./useFoxQuery";

const FoxMapView = lazyPanel(() => import("./FoxMapView"));

const VIEW_LABELS = {
  ready: msg({ context: "view of work that can land" })`Ready`,
  map: msg({ context: "view of the repository" })`Map`,
  code: msg({ context: "view of symbols" })`Code`,
  memory: msg({ context: "view of what agents leave for the next one" })`Handoffs`,
} as const satisfies Record<FoxView, unknown>;

/** Views that show nothing until fox-db has read the project. */
const NEEDS_INDEX: ReadonlySet<FoxView> = new Set(["map", "code"]);

export default function FoxPanel({ workspace }: { readonly workspace: FoxWorkspace }) {
  const gt = useGT();
  const m = useMessages();
  const { threadRef } = workspace;
  const { view: chosen } = useFoxPanelSelection(threadRef);
  const diagnostics = useFoxQuery(workspace, () =>
    foxdbDiagnostics({
      environmentId: threadRef.environmentId,
      input: {
        projectId: workspace.project.id,
        ...(workspace.threadId === null ? {} : { threadId: workspace.threadId }),
      },
    }),
  );
  const index =
    workspace.worktreePath === null
      ? diagnostics.data?.projectIndex
      : diagnostics.data?.worktreeIndex;
  const unindexed = index === "unindexed";
  const views = unindexed ? FOX_VIEWS.filter((entry) => !NEEDS_INDEX.has(entry)) : FOX_VIEWS;
  const view = views.includes(chosen) ? chosen : "ready";
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="border-b border-border/60 px-3 py-2">
        <ToggleGroup
          aria-label={gt`Fox views`}
          value={[view]}
          onValueChange={([value]) => {
            const next = FOX_VIEWS.find((candidate) => candidate === value);
            if (next) useFoxPanelStore.getState().select(threadRef, { view: next });
          }}
        >
          {views.map((value) => (
            <Toggle key={value} value={value}>
              {m(VIEW_LABELS[value])}
            </Toggle>
          ))}
        </ToggleGroup>
      </div>
      <FoxdbUpdateNotice environmentId={threadRef.environmentId} className="px-3 pt-3" />
      {unindexed ? (
        <div className="px-3 pt-3">
          <FoxProblem
            environmentId={threadRef.environmentId}
            projectId={workspace.project.id}
            worktreePath={workspace.worktreePath}
            reason="unindexed"
            onRetry={diagnostics.refresh}
            onIndexWorktree={() => workspace.onRunCommand(gt`Index`, "fox index .")}
          />
        </div>
      ) : null}
      <FoxScroller key={view} workspace={workspace} view={view} />
    </div>
  );
}

function FoxScroller({
  workspace,
  view,
}: {
  readonly workspace: FoxWorkspace;
  readonly view: FoxView;
}) {
  const { threadRef } = workspace;
  const [restoreScroll] = useState(() => (element: HTMLDivElement | null) => {
    if (element) element.scrollTop = foxScrollPosition.read(threadRef, view);
  });
  return (
    <div
      ref={restoreScroll}
      className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto p-3"
      onScroll={(event) => foxScrollPosition.write(threadRef, view, event.currentTarget.scrollTop)}
    >
      {view === "ready" ? (
        <FoxReadyView workspace={workspace} />
      ) : view === "map" ? (
        <FoxMapView workspace={workspace} />
      ) : view === "code" ? (
        <FoxCodeView workspace={workspace} />
      ) : (
        <FoxThreadMemory workspace={workspace} />
      )}
    </div>
  );
}

function FoxThreadMemory({ workspace }: { readonly workspace: FoxWorkspace }) {
  const [place, setPlace] = useState<FoxMemoryPlace>({ view: "board", reference: null });
  return (
    <FoxMemoryView
      project={scopeProjectRef(workspace.threadRef.environmentId, workspace.project.id)}
      place={place}
      onlyHandoffs
      onOpen={setPlace}
      threadRef={workspace.threadRef}
      visible={workspace.visible}
    />
  );
}
