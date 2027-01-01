import { attentionItemsAtom, type AttentionItem } from "./attention";
import { attentionReasonLabel } from "./attention.logic";
import type { MessageResolver } from "../i18n/messages";
import { formatUpcomingTimestamp } from "../timestampFormat";
import { getClientSettings } from "../hooks/useSettings";
import { threadLimitNoticeResetAt } from "@t3tools/client-runtime/state/thread-execution";
import { useAtomValue } from "@effect/atom-react";
import { AuthTerminalReadScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { TerminalProgramStatus } from "@t3tools/contracts/terminal";
import type { RaceStatus } from "@t3tools/contracts/swarm";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentAtomList, environmentIdsKey } from "./environmentAtomList";
import { orchestrationEnvironment } from "./orchestration";
import { environmentSummaries } from "./presentation";
import { knownTerminalSessionsAtom } from "./terminalSessions";
import { readEnvironmentScope, useEnvironmentsWithScope } from "./session";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  activeSubagentsByParent,
  AGENT_LIST_STATES,
  agentStateSince,
  type AgentListEntry,
  type AgentListPlacement,
  type AgentListState,
  describeAgentRequest,
  describeUsageLimit,
  firstTextLine,
  nextAgentNeedingYou,
  placeAgentList,
  resolveAgentListState,
} from "@t3tools/client-runtime/state/agent-list";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { partitionThreadList } from "@t3tools/client-runtime/state/thread-list";
import { threadWokeAt } from "@t3tools/client-runtime/state/thread-settled";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg, type useMessages } from "gt-react";
import * as Schema from "effect/Schema";
import { type PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from "react";

import { resolveThreadLastVisitedAt } from "../components/Sidebar.logic";
import { useLocalStorage } from "../hooks/useLocalStorage";
import { useUiStateStore } from "../uiStateStore";
import { readDelegatedUnderParent, readVisibleThreadShells } from "./entities";

const LIST_HOLD_MS = 500;
const IDLE_PREVIEW_COUNT = 5;
const COLLAPSED_KEY = "t3code:sidebar:agent-sections-collapsed";
const CollapsedStates = Schema.Array(Schema.String);
const DEFAULT_COLLAPSED: readonly string[] = [];

const keyOf = (thread: EnvironmentThreadShell) =>
  scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));

export const sidebarRaceStatusesAtom = Atom.make((get) => {
  const statuses = new Map<string, RaceStatus>();
  for (const environmentId of get(environmentSummaries.connectedEnvironmentIdsAtom)) {
    const result = get(
      orchestrationEnvironment.swarmGroups({
        environmentId,
        input: { raceStatusesOnly: true },
      }),
    );
    for (const { threadId, status } of AsyncResult.getOrElse(result, () => null)?.raceStatuses ??
      []) {
      statuses.set(scopedThreadKey(scopeThreadRef(environmentId, threadId)), status);
    }
  }
  return statuses;
});

type BlockedTerminal = Pick<TerminalProgramStatus, "state" | "message">;

const blockedTerminals = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => {
    const sessions = get(knownTerminalSessionsAtom(environmentId, null)) ?? [];
    const entries = new Map<string, BlockedTerminal>();
    for (const { target, state } of sessions) {
      const program = state.summary?.programStatus;
      if (
        (state.status === "running" || state.status === "starting") &&
        program?.state === "blocked" &&
        target.threadId !== null
      ) {
        const key = scopedThreadKey(scopeThreadRef(environmentId, target.threadId));
        if (!entries.has(key)) entries.set(key, { state: program.state, message: program.message });
      }
    }
    return entries.size === 0 ? "" : JSON.stringify([...entries]);
  }),
);

const terminalBlocksByEnvironment = environmentAtomList(
  "agent-list-terminal-blocks",
  blockedTerminals,
);

function readBlockedTerminal(thread: EnvironmentThreadShell): BlockedTerminal | undefined {
  if (!readEnvironmentScope(thread.environmentId, AuthTerminalReadScope)) return undefined;
  const raw = appAtomRegistry.get(blockedTerminals(thread.environmentId));
  return raw === ""
    ? undefined
    : new Map(JSON.parse(raw) as Array<[string, BlockedTerminal]>).get(keyOf(thread));
}

export function agentEntry(
  thread: EnvironmentThreadShell,
  localVisits: Readonly<Record<string, string>>,
  now: string,
  terminalProgram?: BlockedTerminal,
  raceStatus?: RaceStatus,
): AgentListEntry<EnvironmentThreadShell> {
  const key = keyOf(thread);
  const lastVisitedAt = resolveThreadLastVisitedAt(thread.lastVisitedAt, localVisits[key]);
  const wokeAt = threadWokeAt(thread, { now });
  const woke =
    wokeAt !== null &&
    (lastVisitedAt === undefined || Date.parse(lastVisitedAt) < Date.parse(wokeAt));
  const state = resolveAgentListState(
    { ...thread, lastVisitedAt, terminalProgram },
    { woke, raceStatus },
  );
  const since = agentStateSince(thread, state);
  return {
    key,
    state,
    since:
      state === "idle" && lastVisitedAt !== undefined
        ? Math.max(since, Date.parse(lastVisitedAt))
        : since,
    item: thread,
  };
}

const attentionThreadKeysAtom = Atom.make(
  (get) => new Set(get(attentionItemsAtom).map(({ ref }) => scopedThreadKey(ref))),
);

/** Open chats that need the person, by thread key. */
export const useAttentionThreadKeys = () => useAtomValue(attentionThreadKeysAtom);

function placeAttention(
  row: AgentListEntry<EnvironmentThreadShell>,
  attention: ReadonlySet<string>,
): AgentListEntry<EnvironmentThreadShell> {
  const state = attention.has(row.key)
    ? "needs-you"
    : row.state === "needs-you"
      ? "idle"
      : row.state;
  return row.state === state ? row : { ...row, state };
}

export interface AgentSection {
  readonly state: AgentListState;
  readonly count: number;
  readonly expanded: boolean;
  readonly toggle: (() => void) | undefined;
  readonly more: { readonly showingAll: boolean; readonly toggle: () => void } | null;
  readonly threads: readonly EnvironmentThreadShell[];
  /** The open agent's subagents at work, by the key of the thread they work for. */
  readonly subagents: ReadonlyMap<string, readonly EnvironmentThreadShell[]>;
  readonly groupWorkers: ReadonlyMap<string, ReadonlySet<string>>;
}

const NO_PLACEMENT: AgentListPlacement = [];
const NO_THREADS: readonly EnvironmentThreadShell[] = [];

/** The unpinned threads by what their agent is doing. Null when there is nothing to group. */
export function useAgentSections(input: {
  readonly enabled: boolean;
  readonly hold: boolean;
  readonly threads: readonly EnvironmentThreadShell[];
  readonly allThreads: readonly EnvironmentThreadShell[];
  readonly raceStatuses: ReadonlyMap<string, RaceStatus>;
  readonly openThreadKey: string | null;
  readonly openTabKeys: readonly string[];
  readonly now: string;
  /** Folded sections are kept per way to organize the list. */
  readonly foldKey?: string | undefined;
  readonly compare?: Parameters<typeof placeAgentList<EnvironmentThreadShell>>[0]["compare"];
  readonly showSubagents: boolean;
}): readonly AgentSection[] | null {
  const localVisits = useUiStateStore((state) => state.threadLastVisitedAtById);
  const environmentIds = input.enabled
    ? [...new Set(input.allThreads.map((thread) => thread.environmentId))]
    : [];
  const allowed = useEnvironmentsWithScope(
    environmentIds.map((environmentId) => ({ environmentId })),
    AuthTerminalReadScope,
  );
  const readableIds = environmentIds.filter((id) => allowed.has(id));
  const terminalPrograms = new Map(
    useAtomValue(terminalBlocksByEnvironment(environmentIdsKey(readableIds))).flatMap((raw) =>
      raw === "" ? [] : (JSON.parse(raw) as Array<[string, BlockedTerminal]>),
    ),
  );

  const [collapsed, setCollapsed] = useLocalStorage(
    input.foldKey === undefined ? COLLAPSED_KEY : `${COLLAPSED_KEY}:${input.foldKey}`,
    DEFAULT_COLLAPSED,
    CollapsedStates,
  );
  const attention = useAtomValue(attentionThreadKeysAtom);
  const [showAllIdle, setShowAllIdle] = useState(false);
  const [previous, setPrevious] = useState(NO_PLACEMENT);
  const placed = placeAgentList({
    entries: input.enabled
      ? input.threads.map((thread) =>
          placeAttention(
            agentEntry(
              thread,
              localVisits,
              input.now,
              terminalPrograms.get(keyOf(thread)),
              input.raceStatuses.get(keyOf(thread)),
            ),
            attention,
          ),
        )
      : [],
    previous,
    hold: input.hold,
    openKey: null,
    compare: input.compare,
  });
  const moved =
    placed.length !== previous.length ||
    placed.some(
      (row, index) => row.key !== previous[index]?.key || row.state !== previous[index]?.state,
    );
  if (moved) setPrevious(placed.map(({ key, state }) => ({ key, state })));
  if (!input.enabled) return null;
  // Only the open agent, or the parent of the open subagent, lists its subagents.
  const subagents = new Map(
    [
      ...activeSubagentsByParent(
        input.allThreads,
        (environmentId, threadId) => `${environmentId}:${threadId}`,
      ),
    ].filter(
      ([parentKey, children]) =>
        parentKey === input.openThreadKey ||
        children.some((child) => keyOf(child) === input.openThreadKey),
    ),
  );
  const groupWorkers = new Map<string, Set<string>>();
  for (const { id, lineage, environmentId } of input.allThreads) {
    if (lineage.relationshipToParent !== "subagent" || lineage.parentThreadId === null) continue;
    const parent = `${environmentId}:${lineage.parentThreadId}`;
    const workers = groupWorkers.get(parent) ?? new Set<string>();
    workers.add(id);
    groupWorkers.set(parent, workers);
  }
  return AGENT_LIST_STATES.flatMap((state) => {
    const rows = placed.filter((row) => row.state === state);
    if (rows.length === 0) return [];
    const idle = state === "idle";
    const expanded = idle || !collapsed.includes(state);
    const keepsRow = (key: string) =>
      key === input.openThreadKey || input.openTabKeys.includes(key);
    const hasIdleTail = idle && rows.slice(IDLE_PREVIEW_COUNT).some((row) => !keepsRow(row.key));
    return [
      {
        state,
        count: rows.length,
        expanded,
        toggle: idle
          ? undefined
          : () =>
              setCollapsed((current) =>
                current.includes(state)
                  ? current.filter((name) => name !== state)
                  : [...current, state],
              ),
        more: hasIdleTail
          ? { showingAll: showAllIdle, toggle: () => setShowAllIdle((all) => !all) }
          : null,
        threads: rows
          .filter(
            (row, index) =>
              (expanded && (!idle || showAllIdle || index < IDLE_PREVIEW_COUNT)) ||
              keepsRow(row.key),
          )
          .map((row) => row.item),
        subagents:
          expanded && input.showSubagents ? subagents : new Map<string, typeof NO_THREADS>(),
        groupWorkers,
      },
    ];
  });
}

async function duringMenu<T>(show: () => Promise<T>, beginMenu: () => () => void): Promise<T> {
  const endMenu = beginMenu();
  try {
    return await show();
  } finally {
    endMenu();
  }
}

export function useListHold() {
  const [pointerInside, setPointerInside] = useState(false);
  const [recentPress, setRecentPress] = useState(false);
  const [menus, setMenus] = useState(0);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const holdAfterPress = () => {
    clearTimeout(timer.current);
    setRecentPress(true);
    timer.current = setTimeout(() => setRecentPress(false), LIST_HOLD_MS);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the hold timer when the list unmounts
  useEffect(() => () => clearTimeout(timer.current), []);
  const beginMenu = () => {
    setMenus((count) => count + 1);
    return () => setMenus((count) => count - 1);
  };
  return {
    beginMenu,
    held: pointerInside || recentPress || menus > 0,
    duringMenu: <T>(show: () => Promise<T>) => duringMenu(show, beginMenu),
    handlers: {
      onPointerEnter: (event: ReactPointerEvent) => {
        if (event.pointerType === "mouse") setPointerInside(true);
      },
      onPointerLeave: () => setPointerInside(false),
      onPointerDownCapture: holdAfterPress,
      onClickCapture: holdAfterPress,
    },
  };
}

/** The agent row's second line, or null for one line. */
export function describeAgentRow(
  thread: EnvironmentThreadShell,
  m: ReturnType<typeof useMessages>,
): string | null {
  const request = describeAgentRequest(
    { ...thread, terminalProgram: readBlockedTerminal(thread) },
    limitUntil(thread, m),
  );
  return request === null ? null : m(request);
}

/** When the usage limit of this chat ends, while that is known and still ahead. */
function limitUntil(thread: EnvironmentThreadShell, m: MessageResolver): string | null {
  const now = Date.now();
  const recovery = thread.limitRecovery;
  const resetAt =
    threadLimitNoticeResetAt(thread, now) ??
    (recovery?.runId === thread.latestRun?.runId ? recovery?.resetAt : null);
  return resetAt && Date.parse(resetAt) > now
    ? formatUpcomingTimestamp(resetAt, getClientSettings().timestampFormat, now, undefined, m)
    : null;
}

export const usageLimitText = (thread: EnvironmentThreadShell, m: MessageResolver): string =>
  m(describeUsageLimit(thread, limitUntil(thread, m)));

/** What this item wants, for a line under its name. The name is not repeated when more is known. */
export function describeChatAttention(
  item: Pick<AttentionItem, "reason" | "name" | "computer" | "stopReason">,
  thread: EnvironmentThreadShell,
  m: MessageResolver,
): string {
  const general = attentionReasonLabel(item.reason, item.name, m, item.computer, item.stopReason);
  if (item.computer !== undefined || item.reason === "goal") return general;
  return describeAgentRow(thread, m) ?? general;
}

export function describeAttention(item: AttentionItem, m: MessageResolver): string {
  if (item.kind === "chat") return describeChatAttention(item, item.thread, m);
  const general = attentionReasonLabel(item.reason, item.name, m, item.computer, item.stopReason);
  if (item.computer !== undefined || item.reason === "goal") return general;
  const { programStatus, finishedCommand } = item.terminal;
  if (programStatus?.state === "blocked") return firstTextLine(programStatus.message) ?? general;
  // The failure can also be a notice of the program, newer than its last command.
  const command =
    finishedCommand?.exitCode && finishedCommand.finishedAt === item.failedAt
      ? firstTextLine(finishedCommand.text)
      : null;
  return command === null ? general : m(msg`${{ name: command }} failed`);
}

/** When a working agent's present turn began. Null while it is not at work. */
export function agentWorkingSince(thread: EnvironmentThreadShell): number | null {
  const state = resolveAgentListState(thread, { woke: false });
  return state === "working" ? agentStateSince(thread, state) : null;
}

/**
 * The next thread that needs the user, pinned ones first and then the longest wait. It covers
 * every project and machine, whatever the sidebar's filter or grouping shows.
 */
export function readNextAgentNeedingYou(current: ScopedThreadRef | null): ScopedThreadRef | null {
  const now = new Date().toISOString();
  const localVisits = useUiStateStore.getState().threadLastVisitedAtById;
  const raceStatuses = appAtomRegistry.get(sidebarRaceStatusesAtom);
  const { pinnedThreads, activeThreads } = partitionThreadList({
    threads: readVisibleThreadShells(),
    now,
    scopedProjectKeys: null,
    delegatedUnderParent: readDelegatedUnderParent(),
    workingShelfEnabled: false,
    raceStatus: (key) => raceStatuses.get(key),
  });
  const attention = appAtomRegistry.get(attentionThreadKeysAtom);
  const place = (threads: readonly EnvironmentThreadShell[]) =>
    placeAgentList({
      entries: threads.map((thread) =>
        placeAttention(
          agentEntry(
            thread,
            localVisits,
            now,
            readBlockedTerminal(thread),
            raceStatuses.get(keyOf(thread)),
          ),
          attention,
        ),
      ),
      previous: NO_PLACEMENT,
      hold: false,
      openKey: null,
    });
  const rows = [...place(pinnedThreads), ...place(activeThreads)];
  const next = nextAgentNeedingYou(rows, current === null ? null : scopedThreadKey(current));
  const thread = rows.find((row) => row.key === next)?.item;
  return thread === undefined ? null : scopeThreadRef(thread.environmentId, thread.id);
}
