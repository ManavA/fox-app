import { goalNeedsPerson } from "@t3tools/client-runtime/state/goals";
import type { GoalStopReason } from "../components/goal/goalStopReasons";
import { allGoalsAtom } from "../components/goal/threadGoals";
import { closingTerminalsAtom } from "../components/terminal/closingTerminals";
import { resolveThreadLastVisitedAt } from "../components/Sidebar.logic";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { environmentTurnedOff } from "@t3tools/client-runtime/state/connections";
import * as Schema from "effect/Schema";
import {
  readLocalStorageValue,
  subscribeLocalStorageKey,
  writeLocalStorageValue,
} from "../hooks/useLocalStorage";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { QUICK_TERMINAL_THREAD_ID, quickTerminalProjectId } from "../quickTerminalStore";
import { useAtomValue } from "@effect/atom-react";
import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import {
  presentThreadShell,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { askedOnComputer } from "@t3tools/client-runtime/state/agent-list";
import { resolveThreadListRowStatus } from "@t3tools/client-runtime/state/thread-status";
import { AuthTerminalReadScope } from "@t3tools/contracts/auth";
import { ThreadId, type EnvironmentId, type ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import {
  NATIVE_TERMINAL_AGENTS,
  readNativeTerminalId,
  type TerminalSummary,
} from "@t3tools/contracts/terminal";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useComposerDraftStore } from "../composerDraftStore";
import { environmentCatalog } from "../connection/catalog";
import { environmentSummaries } from "./presentation";
import { environmentProjects } from "./projects";
import { environmentSession, sessionHasScope } from "./session";
import { environmentShell } from "./shell";
import { terminalEnvironment } from "./terminal";
import { environmentThreadShells } from "./threads";
import { useUiStateStore } from "../uiStateStore";
import {
  chatAttentionReason,
  orderAttention,
  terminalAttention,
  waitingAbove,
  type AttentionReason,
} from "./attention.logic";

interface AttentionBase {
  readonly key: string;
  readonly ref: ScopedThreadRef;
  readonly name: string;
  readonly reason: AttentionReason;
  readonly project: string | undefined;
  /** The other computer where a worker of the chat waits for an approval. */
  readonly computer?: string | undefined;
  /** Why the goal stopped, when the goal is the reason. */
  readonly stopReason?: GoalStopReason | null | undefined;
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
  const item = appAtomRegistry.get(terminalBadgeAtoms(key));
  if (item?.failedAt !== undefined) seeTerminalFailure(key, item.failedAt);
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
const liveThreadIndex = Atom.family((environmentId: EnvironmentId) =>
  Atom.map(liveThreadShells(environmentId), (threads) =>
    threads === undefined ? undefined : new Map(threads.map((thread) => [thread.id, thread])),
  ),
);
const draftProjectIndexAtom = Atom.map(
  draftsAtom,
  (drafts) => new Map(Object.values(drafts).map((draft) => [threadKey(draft), draft.projectId])),
);

const readableTerminals = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): readonly TerminalSummary[] => {
    if (
      !sessionHasScope(
        get(environmentSession.sessionStateAtom(environmentId)),
        AuthTerminalReadScope,
      )
    ) {
      return [];
    }
    const metadata = get(terminalEnvironment.metadata({ environmentId, input: null }));
    return AsyncResult.getOrElse(metadata, () => []);
  }),
);
const terminalIndex = Atom.family((environmentId: EnvironmentId) =>
  Atom.map(
    readableTerminals(environmentId),
    (terminals) =>
      new Map(
        terminals.map((terminal) => [
          terminalAttentionKey(
            { environmentId, threadId: ThreadId.make(terminal.threadId) },
            terminal.terminalId,
          ),
          terminal,
        ]),
      ),
  ),
);

function projectFor(get: Atom.AtomContext, environmentId: EnvironmentId, projectId?: ProjectId) {
  return projectId === undefined ||
    environmentTurnedOff(get(environmentCatalog.catalogValueAtom), environmentId)
    ? undefined
    : get(environmentProjects.environmentProjectIndexAtom(environmentId)).get(projectId);
}

function readChatItem(
  get: Atom.AtomContext,
  ref: ScopedThreadRef,
  raw: OrchestrationV2ThreadShell,
): Extract<AttentionItem, { kind: "chat" }> | undefined {
  if (raw.archivedAt !== null || raw.latestRunStopRequested) return undefined;
  const key = scopedThreadKey(ref);
  const requests = get(environmentThreadShells.rolledUpAlertRequestsAtom(ref.environmentId));
  const thread = presentThreadShell(ref.environmentId, raw, requests.get(raw.id) ?? null);
  const lastVisitedAt = resolveThreadLastVisitedAt(
    thread.lastVisitedAt,
    get(attentionUiAtom).visits[key],
  );
  const status = resolveThreadListRowStatus({
    ...thread,
    connectionPhase: "connected",
    lastVisitedAt,
  });
  const computer = askedOnComputer(status, thread);
  const asked = computer === undefined ? chatAttentionReason(status) : "permission";
  const goal = get(allGoalsAtom).get(key);
  const reason =
    (asked === null || asked === "failed") &&
    goal !== undefined &&
    goalNeedsPerson(goal, raw.latestRunRequestedAt?.epochMilliseconds ?? null)
      ? "goal"
      : asked;
  if (reason === null) return undefined;
  if (
    reason === "failed" &&
    thread.latestRun?.status !== "failed" &&
    lastVisitedAt !== undefined &&
    Date.parse(lastVisitedAt) >= Date.parse(thread.runtime?.updatedAt ?? thread.updatedAt)
  ) {
    return undefined;
  }
  const project = projectFor(get, ref.environmentId, raw.projectId);
  if (
    project?.archivedAt ||
    get(environmentThreadShells.hiddenThreadKeysAtom).has(threadKey(ref))
  ) {
    return undefined;
  }
  return {
    kind: "chat",
    key,
    ref,
    reason,
    computer,
    ...(reason === "goal" ? { stopReason: goal?.stopReason } : {}),
    name: thread.title,
    project: project?.title,
    thread,
  };
}

function readTerminalItem(
  get: Atom.AtomContext,
  ref: ScopedThreadRef,
  terminal: TerminalSummary,
  owner: OrchestrationV2ThreadShell | undefined,
): Extract<AttentionItem, { kind: "terminal" }> | undefined {
  const key = terminalAttentionKey(ref, terminal.terminalId);
  const attention = terminalAttention(terminal, get(seenFailuresAtom)[key] ?? 0);
  if (attention === null || owner?.archivedAt) return undefined;
  const projectId =
    owner?.projectId ??
    get(draftProjectIndexAtom).get(threadKey(ref)) ??
    (ref.threadId === QUICK_TERMINAL_THREAD_ID
      ? quickTerminalProjectId(terminal.terminalId)
      : undefined);
  const project = projectFor(get, ref.environmentId, projectId);
  if (
    project?.archivedAt ||
    get(environmentThreadShells.hiddenThreadKeysAtom).has(threadKey(ref))
  ) {
    return undefined;
  }
  const native = readNativeTerminalId(terminal.terminalId);
  return {
    kind: "terminal",
    key,
    ref,
    ...attention,
    terminal,
    projectId,
    name: native === null ? terminal.label : NATIVE_TERMINAL_AGENTS[native.agent].label,
    project: project?.title,
  };
}

export const paletteTerminalsAtom = Atom.make((get) => {
  const { excluded } = get(attentionUiAtom);
  const closing = get(closingTerminalsAtom);
  const hidden = get(environmentThreadShells.hiddenThreadKeysAtom);
  const environments = get(environmentSummaries.connectedEnvironmentIdsAtom).filter(
    (environmentId) => !excluded.includes(environmentId),
  );
  const terminals = environments.flatMap((environmentId) => {
    const owners = get(liveThreadIndex(environmentId));
    return get(readableTerminals(environmentId)).flatMap((terminal) => {
      const ref = { environmentId, threadId: ThreadId.make(terminal.threadId) };
      const key = threadKey(ref);
      const owner = owners?.get(ref.threadId);
      if (
        closing.get(scopedThreadKey(ref))?.has(terminal.terminalId) ||
        hidden.has(key) ||
        owner?.archivedAt
      )
        return [];
      const quick = ref.threadId === QUICK_TERMINAL_THREAD_ID;
      const projectId =
        owner?.projectId ??
        get(draftProjectIndexAtom).get(key) ??
        (quick ? quickTerminalProjectId(terminal.terminalId) : undefined);
      if (!owner && !quick && projectId === undefined) return [];
      const project = projectFor(get, environmentId, projectId);
      if (project?.archivedAt) return [];
      return [{ ref, terminal, projectId, project: project?.title ?? "", chatTitle: owner?.title }];
    });
  });
  return { terminals, showEnvironment: environments.length > 1 };
});

export const attentionItemsAtom = Atom.make((get): readonly AttentionItem[] => {
  const { excluded } = get(attentionUiAtom);
  const items: Array<{ readonly item: AttentionItem; readonly holdsUp: number }> = [];
  for (const environmentId of get(environmentSummaries.connectedEnvironmentIdsAtom)) {
    if (excluded.includes(environmentId)) continue;
    const threads = get(liveThreadIndex(environmentId));
    if (threads === undefined) continue;
    for (const raw of threads.values()) {
      const item = readChatItem(get, { environmentId, threadId: raw.id }, raw);
      if (item !== undefined) items.push({ item, holdsUp: waitingAbove(raw, threads) });
    }
    for (const terminal of get(readableTerminals(environmentId))) {
      const ref = { environmentId, threadId: ThreadId.make(terminal.threadId) };
      const item = readTerminalItem(get, ref, terminal, threads.get(ref.threadId));
      if (item !== undefined) items.push({ item, holdsUp: 0 });
    }
  }
  return orderAttention(items);
});

const attentionThreadIndex = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => {
    if (
      !get(environmentSummaries.connectedEnvironmentIdsAtom).includes(environmentId) ||
      get(attentionUiAtom).excluded.includes(environmentId)
    ) {
      return undefined;
    }
    return get(liveThreadIndex(environmentId));
  }),
);

const attentionThread = Atom.family((key: string) => {
  const { environmentId, threadId } = parseThreadKey(key);
  return Atom.map(attentionThreadIndex(environmentId), (threads) => threads?.get(threadId));
});

interface AttentionBadge {
  readonly reason: AttentionReason;
  readonly name: string;
  readonly computer?: string | undefined;
  readonly stopReason?: GoalStopReason | null | undefined;
  readonly failedAt?: number;
}

const sameBadge = (left: AttentionBadge | undefined, right: AttentionBadge | undefined) =>
  left?.reason === right?.reason &&
  left?.name === right?.name &&
  left?.computer === right?.computer &&
  left?.stopReason === right?.stopReason &&
  left?.failedAt === right?.failedAt;

const chatBadgeAtoms = Atom.family((key: string) => {
  const ref = parseThreadKey(key);
  return Atom.make((get): AttentionBadge | undefined => {
    const raw = get(attentionThread(key));
    const item = raw === undefined ? undefined : readChatItem(get, ref, raw);
    return (
      item && {
        reason: item.reason,
        name: item.name,
        computer: item.computer,
        stopReason: item.stopReason,
      }
    );
  }).pipe(Atom.withEquality(sameBadge));
});

const decodeTerminalKey = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Tuple([Schema.String, Schema.String])),
);
const terminalBadgeAtoms = Atom.family((key: string) => {
  const [ownerKey] = decodeTerminalKey(key);
  const ref = parseThreadKey(ownerKey);
  const live = Atom.map(
    attentionThreadIndex(ref.environmentId),
    (threads) => threads !== undefined,
  );
  const summary = Atom.map(terminalIndex(ref.environmentId), (terminals) => terminals.get(key));
  return Atom.make((get): AttentionBadge | undefined => {
    if (!get(live)) return undefined;
    const terminal = get(summary);
    if (terminal === undefined) return undefined;
    const item = readTerminalItem(get, ref, terminal, get(attentionThread(ownerKey)));
    return (
      item && {
        reason: item.reason,
        name: item.name,
        ...(item.failedAt === undefined ? {} : { failedAt: item.failedAt }),
      }
    );
  }).pipe(Atom.withEquality(sameBadge));
});

const noItemAtom = Atom.make(() => undefined);
export function useAttentionItem(ref: ScopedThreadRef | null, terminalId?: string) {
  return useAtomValue(
    ref === null
      ? noItemAtom
      : terminalId === undefined
        ? chatBadgeAtoms(threadKey(ref))
        : terminalBadgeAtoms(terminalAttentionKey(ref, terminalId)),
  );
}
