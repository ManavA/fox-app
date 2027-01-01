import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  canStopWork,
  createRunningWorkQuery,
  stoppableWork,
} from "@t3tools/client-runtime/state/running-work";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthTerminalOperateScope,
  AuthTerminalReadScope,
} from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  OPEN_RUNNING_WORK_MENU_ACTION,
  type RunningWorkEntry,
} from "@t3tools/contracts/desktopBootstrap";
import { useRouter } from "@tanstack/react-router";
import * as Atom from "effect/reactivity/Atom";
import { useGT, useLocale } from "gt-react";
import { ActivityIcon } from "lucide-react";
import { createContext, use, useEffect, useState, type ReactNode } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";
import { requestConfirmDialog } from "../../confirmDialog";
import { connectionAtomRuntime } from "../../connection/runtime";
import { openAttentionTerminal } from "../../lib/openAttention";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { registerMenuAction } from "../../shortcuts/dispatcher";
import { environmentAtomList, environmentIdsKey } from "../../state/environmentAtomList";
import { useEnvironments } from "../../state/environments";
import { environmentPresentations } from "../../state/presentation";
import { environmentSession, sessionHasScope } from "../../state/session";
import { terminalEnvironment } from "../../state/terminal";
import { environmentThreadShells, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { useContinueStopped, useStopChats } from "../ask/useStopChats";
import { Button } from "../ui/button";
import { Dialog, DialogFooter, DialogHeader, DialogPopup, DialogTitle } from "../ui/dialog";
import { toastManager } from "../ui/toast";

const query = createRunningWorkQuery(connectionAtomRuntime);
const workByHost = environmentAtomList("web-running-work", (environmentId) =>
  Atom.make((get) => {
    const connected =
      get(environmentPresentations.connectionPhaseAtom(environmentId)) === "connected";
    const session = get(environmentSession.sessionStateAtom(environmentId));
    const canRead =
      sessionHasScope(session, AuthOrchestrationReadScope) &&
      sessionHasScope(session, AuthTerminalReadScope);
    const result =
      connected && canRead
        ? get(query({ environmentId, input: { includeSubagents: true } }))
        : null;
    return {
      work: result?._tag === "Success" ? result.value : null,
      pending: connected && (session.waiting || result?._tag === "Initial"),
      canStopChat: sessionHasScope(session, AuthOrchestrationOperateScope),
      canStopTerminal: sessionHasScope(session, AuthTerminalOperateScope),
    };
  }),
);

const OpenRunningWork = createContext<(() => void) | null>(null);

export function RunningWorkProvider({ children }: { readonly children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const stopChats = useStableCallback(useStopChats());
  const continueStopped = useStableCallback(useContinueStopped());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the desktop menu runs these in this window
  useEffect(() => {
    const disposers = [
      registerMenuAction(
        "stop-everything",
        () => void stopChats(appAtomRegistry.get(environmentThreadShells.threadShellsAtom)),
      ),
      registerMenuAction("continue-stopped", () => void continueStopped()),
    ];
    return () => disposers.forEach((dispose) => dispose());
  }, [stopChats, continueStopped]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- native quit dialog opens this same view
  useEffect(() => registerMenuAction(OPEN_RUNNING_WORK_MENU_ACTION, () => setOpen(true)), []);
  return (
    <OpenRunningWork value={() => setOpen(true)}>
      {children}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogPopup>{open ? <RunningWorkList close={() => setOpen(false)} /> : null}</DialogPopup>
      </Dialog>
    </OpenRunningWork>
  );
}

export function SidebarRunningWork() {
  const gt = useGT();
  const open = use(OpenRunningWork);
  const { environments } = useEnvironments();
  const count = useAtomValue(
    workByHost(environmentIdsKey(environments.map((host) => host.environmentId))),
  ).reduce((sum, { work }) => sum + (work?.length ?? 0), 0);
  return open === null || count === 0 ? null : (
    <Button className="w-fit" size="xs" variant="ghost-muted" onClick={open}>
      <ActivityIcon />
      {gt`${{ count }} running in the background`}
    </Button>
  );
}

type NamedWork = Exclude<RunningWorkEntry, { readonly kind: "unknown" }>;
type StopTarget = { readonly environmentId: EnvironmentId; readonly entry: NamedWork };

function RunningWorkList({ close }: { readonly close: () => void }) {
  const gt = useGT();
  const locale = useLocale();
  const router = useRouter();
  const { environments, isReady } = useEnvironments();
  const work = useAtomValue(
    workByHost(environmentIdsKey(environments.map((host) => host.environmentId))),
  );
  const hosts = environments.map((host, index) => ({
    id: host.environmentId,
    label: host.label,
    ...work[index]!,
  }));
  const stopChat = useOrchestrationCommand(threadEnvironment.interruptTurn, {
    reportFailure: false,
  });
  const stopTerminal = useAtomCommand(terminalEnvironment.close, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const targets = stoppableWork(hosts);
  const allWorkAvailable =
    hosts.every((host) => host.work !== null) &&
    hosts.reduce((count, host) => count + (host.work?.length ?? 0), 0) === targets.length;
  const stopAllLabel = allWorkAvailable ? gt`Stop all` : gt`Stop available work`;
  const askAndStop = async (items: ReadonlyArray<StopTarget>, only: string | undefined) => {
    const bulk = only === undefined;
    if (
      !(await requestConfirmDialog(
        bulk
          ? gt`Stop the available work shown here? Unsaved progress may be lost.`
          : gt`Stop "${{ title: only }}"? Unsaved progress may be lost.`,
        { confirmLabel: bulk ? stopAllLabel : gt`Stop`, variant: "destructive" },
      ))
    )
      return;
    const results = await Promise.allSettled(
      items.map(async ({ environmentId, entry }) => {
        const input = { threadId: entry.threadId };
        return "since" in entry
          ? stopChat({
              environmentId,
              input: entry.kind === "subagent" ? { ...input, subagentId: entry.subagentId } : input,
            })
          : stopTerminal({ environmentId, input: { ...input, terminalId: entry.terminalId } });
      }),
    );
    for (const environmentId of new Set(items.map((item) => item.environmentId))) {
      appAtomRegistry.refresh(query({ environmentId, input: { includeSubagents: true } }));
    }
    if (results.some((result) => result.status === "rejected" || result.value._tag !== "Success")) {
      toastManager.add({ type: "error", title: gt`Some work could not be stopped.` });
    }
  };
  const stop = (items: ReadonlyArray<StopTarget>, only?: string) => {
    setBusy(true);
    return askAndStop(items, only).finally(() => setBusy(false));
  };
  const openWork = async (environmentId: EnvironmentId, item: NamedWork) => {
    close();
    const threadRef = scopeThreadRef(environmentId, item.threadId);
    if ("since" in item) {
      await router.navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(threadRef),
      });
    } else {
      await openAttentionTerminal(router, threadRef, item.terminalId);
    }
  };
  const time = new Intl.DateTimeFormat(locale, { timeStyle: "short" });
  const dateAndTime = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });
  const [today] = useState(() => new Date().toDateString());
  return (
    <>
      <DialogHeader>
        <DialogTitle>{gt`Running in the background`}</DialogTitle>
      </DialogHeader>
      <div className="max-h-[55dvh] overflow-y-auto px-6 pb-4">
        {!isReady ? (
          <p className="text-sm text-muted-foreground">{gt`Checking computers…`}</p>
        ) : null}
        {isReady && hosts.length === 0 ? (
          <p className="text-sm text-muted-foreground">{gt`No computers connected.`}</p>
        ) : null}
        {hosts.map((host) => (
          <section className="border-b border-border py-3 last:border-0" key={host.id}>
            <h3 className="mb-1 text-sm font-medium">{host.label}</h3>
            {host.work === null || host.work.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {host.work !== null
                  ? gt`Nothing running`
                  : host.pending
                    ? gt`Checking…`
                    : gt`Running work unavailable`}
              </p>
            ) : (
              <ul className="divide-y divide-border">
                {host.work.map((entry) => {
                  if (entry.kind === "unknown") {
                    return (
                      <li
                        className="py-2 text-sm text-muted-foreground"
                        key="unknown"
                      >{gt`Some running work could not be identified.`}</li>
                    );
                  }
                  const kind =
                    entry.kind === "chat"
                      ? gt`Chat`
                      : entry.kind === "agent" || entry.kind === "subagent"
                        ? gt`Agent`
                        : gt`Terminal`;
                  const started = "since" in entry || entry.commandStartedAt !== undefined;
                  const stamp = new Date(
                    "since" in entry ? entry.since : (entry.commandStartedAt ?? entry.lastActivity),
                  );
                  const when = Number.isNaN(stamp.getTime())
                    ? null
                    : (stamp.toDateString() === today ? time : dateAndTime).format(stamp);
                  const canStop = canStopWork(host, entry);
                  const title = entry.title || kind;
                  return (
                    <li
                      className="flex items-center gap-2 py-2"
                      key={JSON.stringify([
                        entry.threadId,
                        entry.kind,
                        entry.kind === "subagent"
                          ? entry.subagentId
                          : "terminalId" in entry
                            ? entry.terminalId
                            : null,
                      ])}
                    >
                      <div className="min-w-0 flex-1">
                        <p className="break-words text-sm">{title}</p>
                        <p className="text-xs text-muted-foreground">
                          {kind}
                          {when === null ? null : (
                            <> · {started ? gt`Since ${{ when }}` : gt`Last active ${{ when }}`}</>
                          )}
                        </p>
                      </div>
                      <Button
                        size="xs"
                        variant="ghost"
                        aria-label={gt`Open ${{ title }}`}
                        onClick={() => void openWork(host.id, entry)}
                      >{gt`Open`}</Button>
                      {canStop ? (
                        <Button
                          size="xs"
                          variant="ghost"
                          disabled={busy}
                          aria-label={gt`Stop ${{ title }}`}
                          onClick={() => void stop([{ environmentId: host.id, entry }], title)}
                        >{gt`Stop`}</Button>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        ))}
      </div>
      {targets.length > 0 ? (
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={() => void stop(targets)}>
            {stopAllLabel}
          </Button>
        </DialogFooter>
      ) : null}
    </>
  );
}
