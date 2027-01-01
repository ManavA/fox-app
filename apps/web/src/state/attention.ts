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
  type SubagentRequest,
} from "@t3tools/client-runtime/state/models";
import type { RaceStatus } from "@t3tools/contracts/swarm";
import { askedOnComputer } from "@t3tools/client-runtime/state/agent-list";
import { needsYouReason, needsYouSince } from "@t3tools/client-runtime/state/needs-you";
import { isShownUnderParent, subagentRequest } from "@t3tools/client-runtime/state/threads";
import type { Goal } from "@t3tools/contracts/goal";
import { sidebarRaceStatusesAtom } from "./raceStatuses";
import { resolveThreadListStatus } from "@t3tools/client-runtime/state/thread-status";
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
  /** The chat that a worker works for. */
  readonly parentName?: string | undefined;
  /** Its own computer, while more than one is connected. */
  readonly place?: string | undefined;
  /** When it began to wait, epoch milliseconds on its computer's clock. */
  readonly since?: number | undefined;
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

function projectFor(
  get: <A>(atom: Atom.Atom<A>) => A,
  environmentId: EnvironmentId,
  projectId?: ProjectId,
) {
  return projectId === undefined ||
    environmentTurnedOff(get(environmentCatalog.catalogValueAtom), environmentId)
    ? undefined
    : get(environmentProjects.environmentProjectIndexAtom(environmentId)).get(projectId);
}

export interface ChatNeed {
  readonly reason: AttentionReason | null;
  readonly thread: EnvironmentThreadShell;
  /** Set when `goal` is the reason. */
  readonly goal: Goal | undefined;
  /** Who else says it: a chat above in the same list, or one that the list leaves out but that still alerts. */
  readonly told: "list" | "alert" | undefined;
  /** It asks for something a chat above may show, so the answer depends on that one too. */
  readonly asksAbove: boolean;
}

const parentRef = (
  environmentId: EnvironmentId,
  { delegatedFrom, lineage }: OrchestrationV2ThreadShell,
) =>
  delegatedFrom ??
  (lineage.parentThreadId !== null &&
  (lineage.relationshipToParent === "subagent" || lineage.sideChat === true)
    ? { environmentId, threadId: lineage.parentThreadId }
    : undefined);

/** Whether a chat above really shows what this one asks, here or further up. */
function toldAbove(
  get: <A>(atom: Atom.Atom<A>) => A,
  parent: ScopedThreadRef,
  now: string,
  below: ReadonlySet<string>,
): ChatNeed["told"] {
  const { environmentId, threadId } = parent;
  const key = threadKey(parent);
  const raw = get(liveThreadIndex(environmentId))?.get(threadId);
  if (
    raw === undefined ||
    below.has(key) ||
    !get(environmentThreadShells.rolledUpAlertRequestsAtom(environmentId)).has(threadId) ||
    get(environmentThreadShells.hiddenThreadKeysAtom).has(key)
  ) {
    return undefined;
  }
  const { reason, told } = readChatNeed(get, parent, raw, now, new Set([...below, key]));
  if (reason !== "permission" && reason !== "question") return told;
  return get(environmentSummaries.connectedEnvironmentIdsAtom).includes(environmentId) &&
    !get(attentionUiAtom).excluded.includes(environmentId) &&
    !projectFor(get, environmentId, raw.projectId)?.archivedAt
    ? "list"
    : "alert";
}

const isStopping = (raw: OrchestrationV2ThreadShell) =>
  raw.latestRunStopRequested === true && (raw.activityRunStatus ?? raw.activeRunId) !== null;

/**
 * What one chat needs the person for. A worker with its own request asks for itself; everything
 * else a worker or a side chat asks shows once, on the topmost chat that can show it.
 */
function readChatNeed(
  get: <A>(atom: Atom.Atom<A>) => A,
  ref: ScopedThreadRef,
  source: OrchestrationV2ThreadShell,
  now: string,
  below: ReadonlySet<string> = new Set([threadKey(ref)]),
): ChatNeed {
  const key = scopedThreadKey(ref);
  // The run that is being stopped takes its own request with it.
  const raw = isStopping(source) ? { ...source, pendingRuntimeRequest: null } : source;
  const sideChat = raw.lineage.sideChat === true;
  const child =
    !sideChat &&
    isShownUnderParent(ref, raw.lineage, get(environmentThreadShells.delegatedUnderParentAtom));
  const own = subagentRequest(raw);
  const asksItself = child && raw.pendingRuntimeRequest !== null && own !== null;
  const request = asksItself
    ? null
    : (get(environmentThreadShells.rolledUpAlertRequestsAtom(ref.environmentId)).get(raw.id) ??
      null);
  const shell = presentThreadShell(ref.environmentId, raw, request);
  const asksAbove = sideChat
    ? shell.hasPendingApprovals || shell.hasPendingUserInput || request !== null
    : child && !asksItself && (own !== null || request !== null);
  const parent = asksAbove ? parentRef(ref.environmentId, raw) : undefined;
  const told = parent && toldAbove(get, parent, now, below);
  const lastVisitedAt = resolveThreadLastVisitedAt(
    shell.lastVisitedAt,
    get(attentionUiAtom).visits[key],
  );
  const thread = {
    ...(sideChat && told === "list"
      ? presentThreadShell(ref.environmentId, withoutAsks(raw))
      : shell),
    ...(lastVisitedAt === undefined ? {} : { lastVisitedAt }),
    // The person reads a guest of a side chat there.
    ...(sideChat ? { pendingGuestMessageCount: 0 } : {}),
  };
  const goal = get(allGoalsAtom).get(key);
  const silent =
    raw.archivedAt !== null || (child && !asksItself && (!asksAbove || told === "list"));
  const reason = silent
    ? null
    : needsYouReason(thread, {
        now,
        stopped: raw.latestRunStopRequested === true,
        raceStatus: get(sidebarRaceStatusesAtom).get(key),
        goalNeedsPerson:
          goal !== undefined &&
          goalNeedsPerson(goal, raw.latestRunRequestedAt?.epochMilliseconds ?? null),
      });
  return { reason, thread, goal: reason === "goal" ? goal : undefined, told, asksAbove };
}

const withoutAsks = (raw: OrchestrationV2ThreadShell): OrchestrationV2ThreadShell => ({
  ...raw,
  pendingRuntimeRequest: null,
  pendingBackgroundTasks: raw.pendingBackgroundTasks?.filter(
    (task) => task.needsUserAction !== true,
  ),
});

/** One chat's answer, with everything it was read from. */
interface KeptNeed {
  readonly raw: OrchestrationV2ThreadShell;
  readonly ref: ScopedThreadRef;
  readonly key: string;
  readonly visit: string | undefined;
  readonly goal: Goal | undefined;
  readonly race: RaceStatus | undefined;
  readonly request: SubagentRequest | undefined;
  readonly child: boolean;
  /** When its snooze ends, epoch milliseconds. */
  readonly wakesAt: number;
  readonly need: ChatNeed;
}

export interface ChatNeeds {
  readonly byId: ReadonlyMap<ThreadId, ChatNeed>;
  /** The chats with a reason, in the order of the computer's list. */
  readonly asking: ReadonlyArray<KeptNeed>;
}

const sameRequest = (left: SubagentRequest | undefined, right: SubagentRequest | undefined) =>
  left === right ||
  (left?.request === right?.request &&
    left?.askedAt === right?.askedAt &&
    left?.ask?.title === right?.ask?.title &&
    left?.ask?.kind === right?.ask?.kind &&
    left?.ask?.summary === right?.ask?.summary);

/**
 * What every chat of a computer needs the person for. The list, the count, the alerts, the key and
 * the rows all read it. Each new row of a chat comes here, so only what changed is read again.
 */
export const chatNeedsAtom = Atom.family((environmentId: EnvironmentId) => {
  let kept: ReadonlyMap<ThreadId, KeptNeed> = new Map();
  let previous: ChatNeeds = { byId: new Map(), asking: [] };
  let shared: ReadonlyArray<unknown> = [];
  return Atom.make((get): ChatNeeds => {
    const threads = get(liveThreadIndex(environmentId));
    // While it is away the last answer stays, so its return repeats no alert.
    if (threads === undefined) return previous;
    const requests = get(environmentThreadShells.rolledUpAlertRequestsAtom(environmentId));
    const delegated = get(environmentThreadShells.delegatedUnderParentAtom);
    const { visits } = get(attentionUiAtom);
    const goals = get(allGoalsAtom);
    const races = get(sidebarRaceStatusesAtom);
    const sources = [requests, delegated, visits, goals, races];
    const sameSources = sources.every((source, index) => source === shared[index]);
    shared = sources;
    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();
    const reread = (before: KeptNeed | undefined, raw: OrchestrationV2ThreadShell): KeptNeed => {
      const sameRow = before?.raw === raw && before.wakesAt > nowMs;
      if (sameRow && sameSources && !before.need.asksAbove) return before;
      const ref = before?.ref ?? { environmentId, threadId: raw.id };
      const key = before?.key ?? scopedThreadKey(ref);
      const inputs = {
        visit: visits[key],
        goal: goals.get(key),
        race: races.get(key),
        request: requests.get(raw.id),
        child: isShownUnderParent(ref, raw.lineage, delegated),
      };
      const same =
        sameRow &&
        before.visit === inputs.visit &&
        before.goal === inputs.goal &&
        before.race === inputs.race &&
        before.child === inputs.child &&
        sameRequest(before.request, inputs.request);
      if (same && !before.need.asksAbove) return before;
      const need = readChatNeed(get, ref, raw, now);
      if (same && before.need.reason === need.reason && before.need.told === need.told)
        return before;
      const snoozedUntil = raw.snoozedUntil?.epochMilliseconds ?? 0;
      const wakesAt = snoozedUntil > nowMs ? snoozedUntil : Number.POSITIVE_INFINITY;
      return { ...inputs, raw, ref, key, wakesAt, need };
    };
    const next = new Map<ThreadId, KeptNeed>();
    let changed = threads.size !== kept.size;
    let wake = Number.POSITIVE_INFINITY;
    for (const raw of threads.values()) {
      const before = kept.get(raw.id);
      const entry = reread(before, raw);
      if (entry !== before) changed = true;
      wake = Math.min(wake, entry.wakesAt);
      next.set(raw.id, entry);
    }
    if (Number.isFinite(wake)) {
      const timer = setTimeout(() => get.refreshSelf(), Math.min(wake - nowMs + 1, 2_147_483_647));
      get.addFinalizer(() => clearTimeout(timer));
    }
    if (!changed) return previous;
    kept = next;
    previous = {
      byId: new Map(Array.from(next, ([id, { need }]) => [id, need])),
      asking: [...next.values()].filter(({ need }) => need.reason !== null),
    };
    return previous;
  });
});

function readChatItem(
  get: Atom.AtomContext,
  ref: ScopedThreadRef,
  raw: OrchestrationV2ThreadShell,
  { reason, thread, goal }: ChatNeed,
): Extract<AttentionItem, { kind: "chat" }> | undefined {
  if (reason === null) return undefined;
  const project = projectFor(get, ref.environmentId, raw.projectId);
  if (
    project?.archivedAt ||
    get(environmentThreadShells.hiddenThreadKeysAtom).has(threadKey(ref))
  ) {
    return undefined;
  }
  const parent = raw.lineage.sideChat === true ? undefined : parentRef(ref.environmentId, raw);
  const parentName =
    parent && get(liveThreadIndex(parent.environmentId))?.get(parent.threadId)?.title;
  return {
    kind: "chat",
    key: scopedThreadKey(ref),
    ref,
    reason,
    computer:
      reason === "permission"
        ? askedOnComputer(
            resolveThreadListStatus({ ...thread, connectionPhase: "connected" }),
            thread,
          )
        : undefined,
    ...(goal === undefined ? {} : { stopReason: goal.stopReason }),
    name: thread.title,
    ...(parentName === undefined ? {} : { parentName }),
    since:
      goal?.endedAt === undefined || goal.endedAt === null
        ? needsYouSince(thread)
        : Date.parse(goal.endedAt),
    ...placeOf(get, ref.environmentId),
    project: project?.title,
    thread,
  };
}

/** Which computer it is on, once there is more than one to tell apart. */
function placeOf(get: Atom.AtomContext, environmentId: EnvironmentId): { readonly place?: string } {
  if (get(environmentSummaries.connectedEnvironmentIdsAtom).length < 2) return {};
  const place = get(environmentSummaries.identitiesAtom).find(
    (identity) => identity.environmentId === environmentId,
  )?.label;
  return place === undefined ? {} : { place };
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
    since: attention.failedAt ?? terminal.notice?.at,
    ...placeOf(get, ref.environmentId),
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

const sameFields = (left: object, right: object) => {
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every((key) => Reflect.get(left, key) === Reflect.get(right, key))
  );
};
const sameItems = (left: readonly AttentionItem[], right: readonly AttentionItem[]) =>
  left.length === right.length && left.every((item, index) => sameFields(item, right[index]!));

export const attentionItemsAtom = Atom.make((get): readonly AttentionItem[] => {
  const { excluded } = get(attentionUiAtom);
  const items: Array<{ readonly item: AttentionItem; readonly holdsUp: number }> = [];
  for (const environmentId of get(environmentSummaries.connectedEnvironmentIdsAtom)) {
    if (excluded.includes(environmentId)) continue;
    const threads = get(liveThreadIndex(environmentId));
    if (threads === undefined) continue;
    for (const { ref, raw, need } of get(chatNeedsAtom(environmentId)).asking) {
      const item = readChatItem(get, ref, raw, need);
      if (item !== undefined) items.push({ item, holdsUp: waitingAbove(raw, threads) });
    }
    for (const terminal of get(readableTerminals(environmentId))) {
      const ref = { environmentId, threadId: ThreadId.make(terminal.threadId) };
      const item = readTerminalItem(get, ref, terminal, threads.get(ref.threadId));
      if (item !== undefined) items.push({ item, holdsUp: 0 });
    }
  }
  return orderAttention(items);
}).pipe(Atom.withEquality(sameItems));

/**
 * The item each chat's row stands for. A chat above an asking worker is in it too, with the
 * worker's item, because workers have no row of their own.
 */
export const attentionRowsAtom = Atom.make((get): ReadonlyMap<string, AttentionItem> => {
  const rows = new Map<string, AttentionItem>();
  const items = get(attentionItemsAtom);
  for (const item of items) {
    const key = scopedThreadKey(item.ref);
    if (!rows.has(key)) rows.set(key, item);
  }
  for (const item of items) {
    const seen = new Set<string>();
    let ref: ScopedThreadRef | undefined = item.kind === "chat" ? item.ref : undefined;
    while (ref !== undefined && !seen.has(threadKey(ref))) {
      seen.add(threadKey(ref));
      const key = scopedThreadKey(ref);
      if (!rows.has(key)) rows.set(key, item);
      const raw = get(liveThreadIndex(ref.environmentId))?.get(ref.threadId);
      ref = raw && parentRef(ref.environmentId, raw);
    }
  }
  return rows;
}).pipe(
  Atom.withEquality(
    (left: ReadonlyMap<string, AttentionItem>, right: ReadonlyMap<string, AttentionItem>) =>
      left.size === right.size && [...left].every(([key, row]) => right.get(key) === row),
  ),
);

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
  readonly failedAt?: number | undefined;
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
    const need = get(chatNeedsAtom(ref.environmentId)).byId.get(ref.threadId);
    const item = raw && need && readChatItem(get, ref, raw, need);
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

const sameRow = (left: AttentionItem | undefined, right: AttentionItem | undefined) =>
  sameBadge(left, right) &&
  left?.key === right?.key &&
  left?.since === right?.since &&
  (left?.kind !== "chat" || right?.kind !== "chat" || left.thread.source === right.thread.source);
const attentionRow = Atom.family((key: string) =>
  Atom.map(attentionRowsAtom, (rows) => rows.get(key)).pipe(Atom.withEquality(sameRow)),
);
/** What the row of a chat asks for, its workers included. */
export const useAttentionRow = (ref: ScopedThreadRef) =>
  useAtomValue(attentionRow(scopedThreadKey(ref)));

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
