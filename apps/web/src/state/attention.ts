import { resolveThreadLastVisitedAt } from "../components/Sidebar.logic";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import * as Schema from "effect/Schema";
import {
  readLocalStorageValue,
  subscribeLocalStorageKey,
  writeLocalStorageValue,
} from "../hooks/useLocalStorage";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { QUICK_TERMINAL_THREAD_ID, quickTerminalProjectId } from "../quickTerminalStore";
import { useAtomValue } from "@effect/atom-react";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  presentThreadShell,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { resolveThreadListRowStatus } from "@t3tools/client-runtime/state/thread-status";
import { AuthTerminalReadScope } from "@t3tools/contracts/auth";
import { ThreadId, type EnvironmentId, type ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  NATIVE_TERMINAL_AGENTS,
  readNativeTerminalId,
  type TerminalSummary,
} from "@t3tools/contracts/terminal";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useComposerDraftStore } from "../composerDraftStore";
import { environmentSummaries } from "./presentation";
import { environmentProjects } from "./projects";
import { environmentSession, sessionHasScope } from "./session";
import { environmentShell } from "./shell";
import { terminalEnvironment } from "./terminal";
import { environmentThreadShells } from "./threads";
import { useUiStateStore } from "../uiStateStore";
import { chatAttentionReason, terminalAttention, type AttentionReason } from "./attention.logic";

interface AttentionBase {
  readonly key: string;
  readonly ref: ScopedThreadRef;
  readonly name: string;
  readonly reason: AttentionReason;
  readonly project: string | undefined;
}
export type AttentionItem = AttentionBase &
  (
    | { readonly kind: "chat"; readonly thread: EnvironmentThreadShell }
    | {
        readonly kind: "terminal";
        readonly terminal: TerminalSummary;
        readonly projectId: ProjectId | undefined;
        readonly failedAt?: number;
      }
  );

const STORAGE_KEY = "fox:seen-terminal-failures";
const SeenFailures = Schema.Record(Schema.String, Schema.Number);
const readSeenFailures = () => readLocalStorageValue(STORAGE_KEY, {}, SeenFailures);
const seenFailuresAtom = Atom.make((get) => {
  get.addFinalizer(subscribeLocalStorageKey(STORAGE_KEY, () => get.setSelf(readSeenFailures())));
  return readSeenFailures();
});
export function terminalAttentionKey(ref: ScopedThreadRef, terminalId: string): string {
  return JSON.stringify([threadKey(ref), terminalId]);
}

export function seeTerminalFailure(key: string, failedAt: number) {
  writeLocalStorageValue(
    STORAGE_KEY,
    (current) => {
      if ((current[key] ?? 0) >= failedAt) return current;
      const seen = Object.entries({ ...current, [key]: failedAt });
      seen.sort((left, right) => right[1] - left[1]);
      return Object.fromEntries(seen.slice(0, 500));
    },
    {},
    SeenFailures,
    { keepRejected: true },
  );
}

export function seeFocusedTerminalFailure(ref: ScopedThreadRef, terminalId: string) {
  const key = terminalAttentionKey(ref, terminalId);
  const item = appAtomRegistry.get(itemAtoms(key));
  if (item?.kind === "terminal" && item.failedAt !== undefined)
    seeTerminalFailure(key, item.failedAt);
}

const attentionUiAtom = Atom.make((get) => {
  const read = () => {
    const ui = useUiStateStore.getState();
    return { excluded: ui.sidebarExcludedEnvironmentIds, visits: ui.threadLastVisitedAtById };
  };
  get.addFinalizer(
    useUiStateStore.subscribe((next, previous) => {
      if (
        next.sidebarExcludedEnvironmentIds !== previous.sidebarExcludedEnvironmentIds ||
        next.threadLastVisitedAtById !== previous.threadLastVisitedAtById
      )
        get.setSelf(read());
    }),
  );
  return read();
});

const draftsAtom = Atom.make((get) => {
  get.addFinalizer(
    useComposerDraftStore.subscribe((next, previous) => {
      if (next.draftThreadsByThreadKey !== previous.draftThreadsByThreadKey)
        get.setSelf(next.draftThreadsByThreadKey);
    }),
  );
  return useComposerDraftStore.getState().draftThreadsByThreadKey;
});

const liveThreadShells = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => {
    const shell = get(environmentShell.stateValueAtom(environmentId));
    return shell?.status === "live" ? Option.getOrUndefined(shell.snapshot)?.threads : undefined;
  }),
);

export const attentionItemsAtom = Atom.make((get): readonly AttentionItem[] => {
  const { excluded, visits } = get(attentionUiAtom);
  const hidden = get(environmentThreadShells.hiddenThreadKeysAtom);
  const seen = get(seenFailuresAtom);
  const drafts = Object.values(get(draftsAtom));
  const projects = new Map(
    get(environmentProjects.projectsAtom).map((project) => [
      `${project.environmentId}:${project.id}`,
      project,
    ]),
  );
  const items: AttentionItem[] = [];
  for (const environmentId of get(environmentSummaries.connectedEnvironmentIdsAtom)) {
    if (excluded.includes(environmentId)) continue;
    const live = get(liveThreadShells(environmentId));
    if (live === undefined) continue;
    const threads = new Map(live.map((thread) => [thread.id, thread]));
    const requests = get(environmentThreadShells.rolledUpAlertRequestsAtom(environmentId));
    const draftProjects = new Map(
      drafts
        .filter((draft) => draft.environmentId === environmentId)
        .map((draft) => [draft.threadId, draft.projectId]),
    );
    const projectFor = (projectId: ProjectId | undefined) =>
      projects.get(`${environmentId}:${projectId}`);
    for (const raw of threads.values()) {
      const ref = { environmentId, threadId: raw.id };
      const key = scopedThreadKey(ref);
      const project = projectFor(raw.projectId);
      if (
        hidden.has(threadKey(ref)) ||
        raw.archivedAt !== null ||
        project?.archivedAt ||
        raw.latestRunStopRequested
      )
        continue;
      const thread = presentThreadShell(environmentId, raw, requests.get(raw.id) ?? null);
      const lastVisitedAt = resolveThreadLastVisitedAt(thread.lastVisitedAt, visits[key]);
      const reason = chatAttentionReason(
        resolveThreadListRowStatus({
          ...thread,
          connectionPhase: "connected",
          lastVisitedAt,
        }),
      );
      if (reason === null) continue;
      if (
        reason === "failed" &&
        thread.latestRun?.status !== "failed" &&
        lastVisitedAt !== undefined &&
        Date.parse(lastVisitedAt) >= Date.parse(thread.runtime?.updatedAt ?? thread.updatedAt)
      )
        continue;
      items.push({
        kind: "chat",
        key,
        ref,
        reason,
        name: thread.title,
        project: project?.title,
        thread,
      });
    }
    if (
      !sessionHasScope(
        get(environmentSession.sessionStateAtom(environmentId)),
        AuthTerminalReadScope,
      )
    )
      continue;
    const metadata = get(terminalEnvironment.metadata({ environmentId, input: null }));
    for (const terminal of AsyncResult.getOrElse(metadata, () => [])) {
      const ref = { environmentId, threadId: ThreadId.make(terminal.threadId) };
      const owner = threads.get(ref.threadId);
      const projectId =
        owner?.projectId ??
        draftProjects.get(ref.threadId) ??
        (ref.threadId === QUICK_TERMINAL_THREAD_ID
          ? quickTerminalProjectId(terminal.terminalId)
          : undefined);
      const project = projectFor(projectId);
      const thread = threadKey(ref);
      if (hidden.has(thread) || owner?.archivedAt || project?.archivedAt) continue;
      const key = terminalAttentionKey(ref, terminal.terminalId);
      const attention = terminalAttention(terminal, seen[key] ?? 0);
      const native = readNativeTerminalId(terminal.terminalId);
      if (attention === null) continue;
      items.push({
        kind: "terminal",
        key,
        ref,
        ...attention,
        terminal,
        projectId,
        name: native === null ? terminal.label : NATIVE_TERMINAL_AGENTS[native.agent].label,
        project: project?.title,
      });
    }
  }
  return items;
});

const itemsByKeyAtom = Atom.make(
  (get) => new Map(get(attentionItemsAtom).map((item) => [item.key, item])),
);
const itemAtoms = Atom.family((key: string) => Atom.make((get) => get(itemsByKeyAtom).get(key)));
const noItemAtom = Atom.make(() => undefined);
export function useAttentionItem(ref: ScopedThreadRef | null, terminalId?: string) {
  return useAtomValue(
    ref === null
      ? noItemAtom
      : itemAtoms(
          terminalId === undefined ? scopedThreadKey(ref) : terminalAttentionKey(ref, terminalId),
        ),
  );
}
