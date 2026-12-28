import { useStore } from "zustand";
import { reopenLastWorkspaceTab, workspaceLayoutStore } from "../workspaceLayoutStore";
import { workspaceTabRoute } from "../workspace/workspaceTabRoute";
import { useComposerDraftStore } from "../composerDraftStore";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { useClientSettings, useClientSettingsHydrationStatus } from "../hooks/useSettings";
import { workspaceTabFocus } from "../workspace/workspaceLayout";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import { readNewThreadProjectRef } from "../lib/newThreadProject";
import { getStartupThread, getStartupWorkspaceTab } from "../components/sidebar/mainAppLocation";
import { buildThreadRouteParams } from "../threadRoutes";
import { RefreshIcon } from "~/components/ui/refresh-icon";
import { deadlineAfter } from "@t3tools/client-runtime/clock";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { createFileRoute, useRouter, useRouterState } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { isElectron } from "../env";
import { NoProjectsHero } from "../components/NoProjectsHero";
import { Button } from "../components/ui/button";
import { HostedEmptyState } from "../components/HostedEmptyState";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../components/ui/empty";
import { SidebarInset } from "../components/ui/sidebar";
import { WorkspacePageHeader } from "../components/WorkspacePageHeader";
import { pickHomeProject } from "../homeDraft";
import { useDeadlinePassed } from "../hooks/useDeadline";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import {
  readProject,
  useAllEnvironmentShellsBootstrapped,
  useProjects,
  useThreadError,
  useThreadProjection,
  useThreadShell,
  useThreadStatus,
  useVisibleThreadShells,
} from "../state/entities";
import {
  useConnectedEnvironmentIds,
  useEnvironments,
  usePrimaryEnvironment,
} from "../state/environments";
import {
  expectsPrimaryEnvironment,
  useEnvironmentShellHasSnapshot,
  useEnvironmentShellStatus,
} from "../state/shell";

const PRIMARY_STARTUP_TIMEOUT_MS = 5_000;

function ChatIndexRouteView() {
  const { authGateState } = Route.useRouteContext();
  const { environments, isReady } = useEnvironments();

  if (authGateState.status === "hosted-static") {
    if (!isReady) return null;
    if (environments.length === 0) return <HostedEmptyState />;
  }

  return <IndexDraftLanding />;
}

function useStartupThreadState(ref: ScopedThreadRef | null) {
  const shell = useThreadShell(ref);
  const shellStatus = useEnvironmentShellStatus(ref?.environmentId ?? null);
  const visible = shellStatus === "live" ? shell : null;
  const unlisted = visible === null ? ref : null;
  const detail = useThreadProjection(unlisted)?.projection.thread;
  const status = useThreadStatus(unlisted);
  const error = useThreadError(unlisted);
  const thread = visible ?? (status === "live" ? detail : undefined);
  return {
    live: thread?.archivedAt === null && thread.deletedAt === null,
    waiting: ref !== null && thread === undefined && status !== "deleted" && error === null,
  };
}

function IndexDraftLanding() {
  const projects = useProjects();
  const threads = useVisibleThreadShells();
  const bootstrapped = useAllEnvironmentShellsBootstrapped();
  const primary = usePrimaryEnvironment();
  const primaryHasSnapshot = useEnvironmentShellHasSnapshot(primary?.environmentId ?? null);
  const connected = useConnectedEnvironmentIds();
  const handleNewThread = useNewThreadHandler();
  const router = useRouter();
  const [startupThread] = useState(getStartupThread);
  const [savedTab] = useState(getStartupWorkspaceTab);
  const windowLayout = useClientSettings((settings) => settings.windowLayout);
  const hydration = useClientSettingsHydrationStatus();
  const workspaceEmpty = useRouterState({
    select: (state) => state.location.state.workspaceEmpty === true,
  });
  const canReopen = useStore(workspaceLayoutStore, (state) => state.layout.closedTab !== null);
  const gt = useGT();
  const workspace = windowLayout === "tabs" && !workspaceEmpty ? savedTab : null;
  const startupDraft = useComposerDraftStore((store) =>
    workspace?.draftId === undefined ? null : store.getDraftSession(workspace.draftId),
  );
  const host = workspace?.draftId === undefined ? (workspace?.thread ?? null) : null;
  const address = workspace ? workspaceTabFocus(workspace).address : null;
  const split =
    host && address && scopedThreadKey(host) !== scopedThreadKey(address) ? address : null;
  const hostState = useStartupThreadState(host);
  const splitState = useStartupThreadState(split);
  const remembered = useStartupThreadState(startupThread);
  const waitingForLayout =
    savedTab !== null && (hydration === "pending" || hydration === "retrying");
  // Read at effect time; this page can stay mounted while the router is already navigating away.
  const isStillOnIndex = useEffectEvent(() => router.state.location.pathname === "/");
  const startedAttemptRef = useRef<number | null>(null);
  const [startState, setStartState] = useState({ failed: false, retryRequest: 0 });

  // A linked machine's cache can beat primary discovery. Bound the wait in case
  // discovery fails before the primary even has a connection state.
  const [deadline] = useState(() => deadlineAfter(PRIMARY_STARTUP_TIMEOUT_MS));
  const phase = primary?.connection.phase ?? "available";
  const starting = phase === "available" || phase === "connecting";
  const waitingForPrimary =
    !bootstrapped &&
    !primaryHasSnapshot &&
    (starting || phase === "connected") &&
    expectsPrimaryEnvironment();
  const waitingForThread = workspace
    ? hostState.waiting || (hostState.live ? splitState.waiting : remembered.waiting)
    : remembered.waiting;
  const waiting = waitingForPrimary || waitingForThread || waitingForLayout;
  const timedOut = useDeadlinePassed(waiting ? deadline : null);
  const restoreThread =
    (waitingForThread || waitingForLayout) && !timedOut
      ? null
      : hostState.live && host
        ? splitState.live && split
          ? split
          : host
        : remembered.live
          ? startupThread
          : null;
  const restoreHost = hostState.live && (split === null || splitState.live) ? host : null;
  const homeProject = pickHomeProject({
    projects,
    threads,
    connectedEnvironmentIds: connected,
    primary,
  });
  const mostRecentProject = waiting && !timedOut ? null : homeProject;
  const attempt = startState.retryRequest;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- restores a thread or opens a draft while still on the index
  useEffect(() => {
    if (workspaceEmpty && windowLayout === "tabs") return;
    if (startupDraft && workspace && !waitingForLayout && isStillOnIndex()) {
      void router.navigate({ ...workspaceTabRoute(workspace), replace: true });
      return;
    }
    if (restoreThread !== null && isStillOnIndex()) {
      void router.navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(restoreThread),
        ...(restoreHost ? { state: { workspacePrimary: restoreHost } } : {}),
        replace: true,
      });
      return;
    }
    // Starting a draft after the user has left would replace the page they picked.
    if (mostRecentProject === null || startedAttemptRef.current === attempt || !isStillOnIndex()) {
      return;
    }
    const projectRef = scopeProjectRef(mostRecentProject.environmentId, mostRecentProject.id);
    if (readProject(projectRef) === null) {
      return;
    }
    startedAttemptRef.current = attempt;
    void handleNewThread(readNewThreadProjectRef(projectRef), { replace: true })
      .then((opened) => {
        if (opened === null) {
          setStartState((state) => ({ ...state, retryRequest: state.retryRequest + 1 }));
        }
      })
      .catch(() => {
        setStartState((state) => ({ ...state, failed: true }));
      });
  }, [
    attempt,
    handleNewThread,
    mostRecentProject,
    restoreHost,
    restoreThread,
    router,
    startupDraft,
    waitingForLayout,
    windowLayout,
    workspace,
    workspaceEmpty,
  ]);
  if (workspaceEmpty && windowLayout === "tabs") {
    if (bootstrapped && projects.length === 0) return <NoProjectsHero />;
    return (
      <SidebarInset className="h-dvh min-h-0">
        {isElectron ? <WorkspacePageHeader electron /> : null}
        {mostRecentProject ? (
          <div className="flex flex-1 items-center justify-center gap-2">
            <Button
              variant="outline"
              ref={(button) => {
                if (button && button.ownerDocument.activeElement === button.ownerDocument.body) {
                  button.focus({ preventScroll: true });
                }
              }}
              onClick={() =>
                void handleNewThread(
                  readNewThreadProjectRef(
                    scopeProjectRef(mostRecentProject.environmentId, mostRecentProject.id),
                  ),
                )
              }
            >
              <T>New chat</T>
            </Button>
            {canReopen ? (
              <Button
                variant="outline"
                onClick={() => {
                  const tab = reopenLastWorkspaceTab();
                  if (tab) void router.navigate(workspaceTabRoute(tab));
                }}
              >
                {gt`Reopen tab`}
              </Button>
            ) : null}
          </div>
        ) : null}
      </SidebarInset>
    );
  }
  if (restoreThread !== null || (startupDraft && !timedOut)) return null;

  if (mostRecentProject !== null) {
    return startState.failed ? (
      <DraftStartError
        onRetry={() => {
          setStartState((state) => ({
            failed: false,
            retryRequest: state.retryRequest + 1,
          }));
        }}
      />
    ) : null;
  }
  // A pending environment cannot prove the workspace is empty.
  return bootstrapped ? <NoProjectsHero /> : null;
}

function DraftStartError({ onRetry }: { readonly onRetry: () => void }) {
  const gt = useGT();
  const contentArea = workspaceAreaProps("home", 1, gt({ context: "the home screen" })`Home`);
  return (
    <SidebarInset
      {...contentArea}
      role="main"
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      {isElectron ? <WorkspacePageHeader electron /> : null}
      <Empty className="flex-1">
        <EmptyHeader className="max-w-md">
          <EmptyTitle>
            <T>Couldn’t start a new chat</T>
          </EmptyTitle>
          <EmptyDescription>
            <T>The project is still available. Try opening the draft again.</T>
          </EmptyDescription>
          <div className="mt-5 flex justify-center">
            <Button size="sm" onClick={onRetry}>
              <RefreshIcon size="md" />
              <T>Try again</T>
            </Button>
          </div>
        </EmptyHeader>
      </Empty>
    </SidebarInset>
  );
}

export const Route = createFileRoute("/_chat/")({
  component: ChatIndexRouteView,
});
