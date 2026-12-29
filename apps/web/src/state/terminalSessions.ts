import { useAtomValue } from "@effect/atom-react";
import {
  combineTerminalSessionState,
  EMPTY_TERMINAL_BUFFER_STATE,
  EMPTY_TERMINAL_SESSION_STATE,
  selectRunningSubprocessTerminalIds,
  selectUrgentTerminalProgram,
  terminalProgramStatuses,
  type KnownTerminalSession,
  type TerminalProgram,
  type TerminalSessionState,
} from "@t3tools/client-runtime/state/terminal";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { AuthTerminalReadScope, AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { TerminalAttachInput, type TerminalSummary } from "@t3tools/contracts/terminal";

import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { closingTerminalsAtom } from "../components/terminal/closingTerminals";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { formatEnvironmentQueryError } from "./query";
import { terminalEnvironment } from "./terminal";
import { environmentAtomList, environmentIdsKey } from "./environmentAtomList";
import {
  environmentSession,
  readEnvironmentScope,
  sessionHasScope,
  useEnvironmentScope,
  useEnvironmentsWithScope,
} from "./session";
import { mSource, msg } from "gt-react";

const EMPTY_KNOWN_TERMINAL_SESSIONS = Object.freeze<ReadonlyArray<KnownTerminalSession>>([]);

interface TerminalMetadataIndex {
  readonly all: ReadonlyArray<TerminalSummary>;
  readonly byThreadId: ReadonlyMap<string, ReadonlyArray<TerminalSummary>>;
  readonly views: Map<EnvironmentId, Map<ThreadId | null, ReadonlyArray<KnownTerminalSession>>>;
}

const metadataIndexes = new WeakMap<ReadonlyArray<TerminalSummary>, TerminalMetadataIndex>();
const sessionsBySummary = new WeakMap<TerminalSummary, Map<EnvironmentId, KnownTerminalSession>>();
// Reuse held groups without retaining old members when their anchor survives in newer snapshots.
const groupsByAnchor = new WeakMap<
  TerminalSummary,
  Map<
    EnvironmentId,
    {
      readonly all?: WeakRef<ReadonlyArray<KnownTerminalSession>>;
      readonly thread?: WeakRef<ReadonlyArray<KnownTerminalSession>>;
    }
  >
>();

function knownSession(
  summary: TerminalSummary,
  environmentId: EnvironmentId,
): KnownTerminalSession {
  let byEnvironment = sessionsBySummary.get(summary);
  const previous = byEnvironment?.get(environmentId);
  if (previous) return previous;
  const session = {
    target: {
      environmentId,
      threadId: ThreadId.make(summary.threadId),
      terminalId: summary.terminalId,
    },
    state: combineTerminalSessionState(summary, EMPTY_TERMINAL_BUFFER_STATE),
  };
  if (!byEnvironment) {
    byEnvironment = new Map();
    sessionsBySummary.set(summary, byEnvironment);
  }
  byEnvironment.set(environmentId, session);
  return session;
}

function terminalMetadataIndex(metadata: ReadonlyArray<TerminalSummary>): TerminalMetadataIndex {
  let index = metadataIndexes.get(metadata);
  if (!index) {
    const compare = new Intl.Collator(undefined, { numeric: true }).compare;
    const all = metadata.toSorted((left, right) => compare(left.terminalId, right.terminalId));
    const byThreadId = new Map<string, TerminalSummary[]>();
    for (const summary of all) {
      const group = byThreadId.get(summary.threadId);
      if (group) group.push(summary);
      else byThreadId.set(summary.threadId, [summary]);
    }
    index = { all, byThreadId, views: new Map() };
    metadataIndexes.set(metadata, index);
  }
  return index;
}

export function selectKnownTerminalSessions(
  metadata: ReadonlyArray<TerminalSummary> | null,
  environmentId: EnvironmentId | null,
  threadId: ThreadId | null,
): ReadonlyArray<KnownTerminalSession> {
  if (environmentId === null || metadata === null || metadata.length === 0) {
    return EMPTY_KNOWN_TERMINAL_SESSIONS;
  }
  const index = terminalMetadataIndex(metadata);
  let views = index.views.get(environmentId);
  const cached = views?.get(threadId);
  if (cached) return cached;
  const summaries = threadId === null ? index.all : index.byThreadId.get(threadId);
  if (!summaries || summaries.length === 0) return EMPTY_KNOWN_TERMINAL_SESSIONS;

  const anchor = summaries[0]!;
  const kind = threadId === null ? "all" : "thread";
  let groups = groupsByAnchor.get(anchor);
  const previousGroups = groups?.get(environmentId);
  const previous = previousGroups?.[kind]?.deref();
  const sessions =
    previous?.length === summaries.length &&
    previous.every((session, index) => session.state.summary === summaries[index])
      ? previous
      : summaries.map((summary) => knownSession(summary, environmentId));
  if (!groups) {
    groups = new Map();
    groupsByAnchor.set(anchor, groups);
  }
  if (sessions !== previous) {
    groups.set(environmentId, { ...previousGroups, [kind]: new WeakRef(sessions) });
  }
  if (!views) {
    views = new Map();
    index.views.set(environmentId, views);
  }
  views.set(threadId, sessions);
  return sessions;
}

const EMPTY_TERMINAL_SESSION_ATOM = Atom.make(EMPTY_TERMINAL_SESSION_STATE).pipe(
  Atom.withLabel("web-terminal-session:empty"),
);

const decodeAttachKey = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Tuple([EnvironmentId, TerminalAttachInput])),
);

const SESSION_KEYS = Object.keys(EMPTY_TERMINAL_SESSION_STATE) as Array<keyof TerminalSessionState>;
const sameTerminalSession = (a: TerminalSessionState, b: TerminalSessionState) =>
  SESSION_KEYS.every((key) => a[key] === b[key]);

// The family key carries the whole launch so an idle atom leaves nothing behind.
const attachedTerminalSessionFamily = Atom.family((key: string) => {
  const decoded = decodeAttachKey(key);
  if (Option.isNone(decoded)) {
    return Atom.make<TerminalSessionState>({
      ...EMPTY_TERMINAL_SESSION_STATE,
      error: msg("Invalid terminal launch input"),
      status: "error",
    }).pipe(Atom.withLabel(`web-terminal-session:${key}`));
  }
  const [environmentId, terminal] = decoded.value;
  const metadataAtom = terminalEnvironment.metadata({ environmentId, input: null });
  const summaryAtom = Atom.map(metadataAtom, (result) => {
    const metadata = AsyncResult.getOrElse(result, () => null);
    const group = metadata && terminalMetadataIndex(metadata).byThreadId.get(terminal.threadId);
    return group?.find((candidate) => candidate.terminalId === terminal.terminalId) ?? null;
  });
  return Atom.make((get): TerminalSessionState => {
    const session = get(environmentSession.sessionStateAtom(environmentId));
    const canRead = sessionHasScope(session, AuthTerminalReadScope);
    const canOperate = sessionHasScope(session, AuthTerminalOperateScope);
    const attach = canOperate
      ? get(
          terminalEnvironment.attach({
            environmentId,
            input: { ...terminal, pansSharedGrid: true },
          }),
        )
      : canRead
        ? get(
            terminalEnvironment.observe({
              environmentId,
              input: { threadId: terminal.threadId, terminalId: terminal.terminalId },
            }),
          )
        : null;
    const summary = canRead ? get(summaryAtom) : null;
    const buffer =
      attach === null
        ? EMPTY_TERMINAL_BUFFER_STATE
        : AsyncResult.getOrElse(attach, () => EMPTY_TERMINAL_BUFFER_STATE);
    const state = combineTerminalSessionState(summary, buffer);
    return attach?._tag === "Failure"
      ? { ...state, error: formatEnvironmentQueryError(attach.cause, mSource), status: "error" }
      : state;
  }).pipe(Atom.withEquality(sameTerminalSession), Atom.withLabel(`web-terminal-session:${key}`));
});

/**
 * One shown terminal's session: its attach (or read-only observe) buffer
 * combined with the metadata summary. Surfaces subscribe to it imperatively so
 * output chunks never re-render React.
 */
export function attachedTerminalSessionAtom(
  environmentId: EnvironmentId | null,
  terminal: TerminalAttachInput | null,
): Atom.Atom<TerminalSessionState> {
  if (environmentId === null || terminal === null) return EMPTY_TERMINAL_SESSION_ATOM;
  return attachedTerminalSessionFamily(JSON.stringify([environmentId, terminal]));
}

const NO_KNOWN_TERMINAL_SESSIONS_ATOM = Atom.make<ReadonlyArray<KnownTerminalSession> | null>(null);

const decodeKnownSessionsKey = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Tuple([EnvironmentId, Schema.NullOr(ThreadId)])),
);

// Derived per thread, so a terminal update elsewhere in the environment notifies no one here.
const knownTerminalSessionsFamily = Atom.family((key: string) => {
  const [environmentId, threadId] = Option.getOrThrow(decodeKnownSessionsKey(key));
  return Atom.make((get) => {
    const metadata = get(terminalEnvironment.metadata({ environmentId, input: null }));
    if (metadata._tag !== "Success") return null;
    const sessions = selectKnownTerminalSessions(metadata.value, environmentId, threadId);
    const closing = get(closingTerminalsAtom);
    const isClosing = ({ target }: KnownTerminalSession) =>
      closing.get(scopedThreadKey(target))?.has(target.terminalId) === true;
    return closing.size > 0 && sessions.some(isClosing)
      ? sessions.filter((session) => !isClosing(session))
      : sessions;
  }).pipe(Atom.withLabel(`web-known-terminal-sessions:${key}`));
});

export function knownTerminalSessionsAtom(
  environmentId: EnvironmentId,
  threadId: ThreadId | null,
): Atom.Atom<ReadonlyArray<KnownTerminalSession> | null> {
  return knownTerminalSessionsFamily(JSON.stringify([environmentId, threadId]));
}

export function useKnownTerminalSessions(input: {
  readonly environmentId: EnvironmentId | null;
  readonly threadId: ThreadId | null;
}): ReadonlyArray<KnownTerminalSession> | null {
  const canRead = useEnvironmentScope(input.environmentId, AuthTerminalReadScope);
  return useAtomValue(
    input.environmentId === null || !canRead
      ? NO_KNOWN_TERMINAL_SESSIONS_ATOM
      : knownTerminalSessionsAtom(input.environmentId, input.threadId),
  );
}

/** "unknown" when this client cannot see the terminal's state. */
export function readTerminalRunState(
  { environmentId, threadId }: ScopedThreadRef,
  terminalId: string,
): "busy" | "idle" | "ended" | "unknown" {
  if (!readEnvironmentScope(environmentId, AuthTerminalReadScope)) return "unknown";
  const state = appAtomRegistry
    .get(knownTerminalSessionsAtom(environmentId, threadId))
    ?.find((session) => session.target.terminalId === terminalId)?.state;
  if (!state) return "unknown";
  if (state.status !== "running" && state.status !== "starting") return "ended";
  return state.hasRunningSubprocess ? "busy" : "idle";
}

/** Whether closing these terminals could stop a program. */
export function canCloseStopProgram(
  threadRef: ScopedThreadRef,
  terminalIds: readonly string[],
): boolean {
  return terminalIds.some((terminalId) => {
    const state = readTerminalRunState(threadRef, terminalId);
    return state === "busy" || state === "unknown";
  });
}

interface TerminalDrawerSessions {
  readonly sessions: ReadonlyArray<KnownTerminalSession>;
  readonly snapshotId: string | symbol;
}

const noTerminalDrawerSessions = Atom.make<TerminalDrawerSessions | null>(null);

const terminalDrawerSessionsFamily = Atom.family((key: string) => {
  const [environmentId, threadId] = Option.getOrThrow(decodeKnownSessionsKey(key));
  return Atom.make((get): TerminalDrawerSessions | null => {
    const metadata = get(terminalEnvironment.metadataFeed({ environmentId, input: null }));
    if (!AsyncResult.isSuccess(metadata)) return null;
    const { terminals, snapshotId } = metadata.value;
    return {
      sessions: selectKnownTerminalSessions(terminals, environmentId, threadId),
      snapshotId,
    };
  }).pipe(
    Atom.withEquality<TerminalDrawerSessions | null>(
      (left, right) => left?.sessions === right?.sessions && left?.snapshotId === right?.snapshotId,
    ),
    Atom.withLabel(`web-terminal-drawer-sessions:${key}`),
  );
});

export function useTerminalDrawerSessions(environmentId: EnvironmentId, threadId: ThreadId) {
  const canRead = useEnvironmentScope(environmentId, AuthTerminalReadScope);
  return useAtomValue(
    canRead
      ? terminalDrawerSessionsFamily(JSON.stringify([environmentId, threadId]))
      : noTerminalDrawerSessions,
  );
}

/** The program in a thread's terminals that most needs the person. */
export function useThreadTerminalProgram(input: {
  readonly environmentId: EnvironmentId | null;
  readonly threadId: ThreadId | null;
}): TerminalProgram | null {
  const canRead = useEnvironmentScope(input.environmentId, AuthTerminalReadScope);
  const encoded = useAtomValue(
    input.environmentId === null || !canRead
      ? NO_KNOWN_TERMINAL_SESSIONS_ATOM
      : knownTerminalSessionsAtom(input.environmentId, input.threadId),
    (sessions) => {
      const program = selectUrgentTerminalProgram(terminalProgramStatuses(sessions ?? []));
      return program === null ? "" : JSON.stringify(program);
    },
  );
  return encoded === "" ? null : (JSON.parse(encoded) as TerminalProgram);
}

const EMPTY_RUNNING_TERMINAL_IDS: ReadonlyArray<string> = [];

export function useThreadRunningTerminalIds(input: {
  readonly environmentId: EnvironmentId | null;
  readonly threadId: ThreadId | null;
}): ReadonlyArray<string> {
  const canRead = useEnvironmentScope(input.environmentId, AuthTerminalReadScope);
  const encoded = useAtomValue(
    input.environmentId === null || !canRead
      ? NO_KNOWN_TERMINAL_SESSIONS_ATOM
      : knownTerminalSessionsAtom(input.environmentId, input.threadId),
    (sessions) => {
      const ids = selectRunningSubprocessTerminalIds(sessions ?? []);
      return ids.length === 0 ? "" : JSON.stringify(ids);
    },
  );
  return encoded === ""
    ? EMPTY_RUNNING_TERMINAL_IDS
    : (JSON.parse(encoded) as ReadonlyArray<string>);
}

export interface SidebarTerminal {
  readonly terminalId: string;
  readonly label: string;
  readonly stopped: boolean;
}

const terminalLabelsFamily = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => {
    const metadata = get(terminalEnvironment.metadata({ environmentId, input: null }));
    if (metadata._tag !== "Success") return "[]";
    return JSON.stringify(
      Array.from(terminalMetadataIndex(metadata.value).byThreadId).flatMap(
        ([threadId, summaries]) => {
          const terminal = summaries.find(
            (entry) =>
              entry.nativeSessionAvailable === true ||
              (entry.status === "running" &&
                (entry.hasRunningSubprocess || entry.programStatus?.state === "blocked")),
          );
          return terminal === undefined
            ? []
            : [
                [
                  threadId,
                  {
                    terminalId: terminal.terminalId,
                    label: terminal.label,
                    stopped: terminal.status !== "running" && terminal.status !== "starting",
                  } satisfies SidebarTerminal,
                ],
              ];
        },
      ),
    );
  }).pipe(Atom.withLabel(`web-terminal-labels:${environmentId}`)),
);
const terminalLabelsListAtom = environmentAtomList("web-terminal-labels", terminalLabelsFamily);
const EMPTY_TERMINALS: ReadonlyMap<string, SidebarTerminal> = new Map();

export function useSidebarTerminalsByThreadKey(
  environmentIds: ReadonlyArray<EnvironmentId>,
  wantedThreadKeys: ReadonlySet<string>,
): ReadonlyMap<string, SidebarTerminal> {
  const readable = useEnvironmentsWithScope(
    environmentIds.map((environmentId) => ({ environmentId })),
    AuthTerminalReadScope,
  );
  const readableIds = environmentIds.filter((environmentId) => readable.has(environmentId));
  const encoded = useAtomValue(terminalLabelsListAtom(environmentIdsKey(readableIds)), (results) =>
    JSON.stringify(
      results.flatMap((raw, index) => {
        const environmentId = readableIds[index];
        return (JSON.parse(raw) as Array<[string, SidebarTerminal]>).flatMap(
          ([threadId, terminal]) => {
            const key = `${environmentId}:${threadId}`;
            return wantedThreadKeys.has(key) ? [[key, terminal]] : [];
          },
        );
      }),
    ),
  );
  return encoded === "[]"
    ? EMPTY_TERMINALS
    : new Map(JSON.parse(encoded) as Array<[string, SidebarTerminal]>);
}
