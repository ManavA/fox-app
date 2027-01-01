import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type TerminalAttachStreamEvent,
  type TerminalMetadataStreamEvent,
  type TerminalProgramStatus,
  type TerminalSessionSnapshot,
  type TerminalSharing,
  type TerminalSummary,
  DEFAULT_MAX_TERMINAL_BUFFER_BYTES,
  readNativeTerminalId,
} from "@t3tools/contracts/terminal";
import {
  appendOutput,
  clearOutput,
  EMPTY_TERMINAL_OUTPUT_STATE,
  resetOutput,
  type TerminalOutputState,
} from "./terminalOutput.ts";

export {
  INITIAL_TERMINAL_OUTPUT_CURSOR,
  readTerminalOutputUpdate,
  terminalOutputReplay,
  terminalOutputText,
  type TerminalOutputCursor,
  type TerminalOutputState,
  type TerminalOutputUpdate,
} from "./terminalOutput.ts";
export { DEFAULT_MAX_TERMINAL_BUFFER_BYTES } from "@t3tools/contracts/terminal";

/** The PTY grid every renderer of a shared terminal draws. */
export interface TerminalGrid {
  readonly cols: number;
  readonly rows: number;
}

export interface TerminalSessionState {
  readonly summary: TerminalSummary | null;
  readonly pid: number | null;
  readonly supportsConditionalWrites: boolean;
  readonly supportsSubmit: boolean;
  readonly output: TerminalOutputState;
  /** Null when the server predates shared terminal geometry. */
  readonly grid: TerminalGrid | null;
  readonly sharing: TerminalSharing | null;
  readonly status: TerminalSessionSnapshot["status"] | "closed";
  readonly error: string | null;
  readonly hasRunningSubprocess: boolean;
  readonly updatedAt: string | null;
  readonly version: number;
  readonly lifecycleVersion: number;
  readonly attachGeneration: number;
  readonly sessionGeneration: string | null;
  readonly lastSequence: number | null;
}

export interface TerminalBufferState {
  readonly pid: number | null;
  readonly supportsConditionalWrites: boolean;
  readonly supportsSubmit: boolean;
  readonly output: TerminalOutputState;
  readonly grid: TerminalGrid | null;
  readonly sharing: TerminalSharing | null;
  readonly status: TerminalSessionSnapshot["status"] | "closed";
  readonly error: string | null;
  readonly updatedAt: string | null;
  readonly version: number;
  readonly lifecycleVersion: number;
  readonly attachGeneration: number;
  readonly sessionGeneration: string | null;
  readonly lastSequence: number | null;
}

export interface KnownTerminalSessionTarget {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly terminalId: string;
}

export interface KnownTerminalSession {
  readonly target: KnownTerminalSessionTarget;
  readonly state: TerminalSessionState;
}

export function terminalPresentations(sessions: ReadonlyArray<KnownTerminalSession>) {
  return sessions
    .flatMap(({ target, state }) => {
      const presentation = state.summary?.presentation;
      return presentation === undefined ? [] : [{ ...presentation, terminalId: target.terminalId }];
    })
    .sort((left, right) => left.id.localeCompare(right.id));
}

export function terminalPresentationSelection(
  previous: {
    readonly requestedId: string | null;
    readonly terminalId: string | null;
    readonly presentationId: string | undefined;
    readonly loaded: boolean;
  },
  requestedId: string | null,
  sessions: ReadonlyArray<KnownTerminalSession> | null,
) {
  const presentation = terminalPresentations(sessions ?? []).at(-1);
  if (
    previous.requestedId !== requestedId ||
    (!previous.loaded && requestedId !== null && sessions !== null)
  ) {
    return {
      requestedId,
      terminalId: null,
      presentationId: presentation?.id,
      loaded: sessions !== null,
    };
  }
  if (presentation && presentation.id !== previous.presentationId) {
    return {
      requestedId,
      terminalId: presentation.terminalId,
      presentationId: presentation.id,
      loaded: true,
    };
  }
  return previous;
}

export function selectRunningSubprocessTerminalIds(
  sessions: ReadonlyArray<KnownTerminalSession>,
): ReadonlyArray<string> {
  return sessions
    .filter((session) => session.state.hasRunningSubprocess)
    .map((session) => session.target.terminalId);
}

export interface TerminalProgram {
  readonly terminalId: string;
  readonly status: TerminalProgramStatus;
}

const PROGRAM_STATE_URGENCY = { idle: 0, done: 1, working: 2, error: 3, blocked: 4 } as const;

/** The program that most needs the person. One that is idle has nothing to say. */
export function selectUrgentTerminalProgram(
  statuses: Iterable<readonly [string, TerminalProgramStatus]>,
): TerminalProgram | null {
  let urgent: TerminalProgram | null = null;
  for (const [terminalId, status] of statuses) {
    if (status.state === "idle") continue;
    if (
      urgent === null ||
      PROGRAM_STATE_URGENCY[status.state] > PROGRAM_STATE_URGENCY[urgent.status.state]
    ) {
      urgent = { terminalId, status };
    }
  }
  return urgent;
}

/** What each terminal's program says it is doing, by terminal id. */
export function terminalProgramStatuses(
  sessions: ReadonlyArray<KnownTerminalSession>,
): ReadonlyMap<string, TerminalProgramStatus> {
  return new Map(
    sessions.flatMap(({ target, state }) =>
      state.summary?.programStatus
        ? [[target.terminalId, state.summary.programStatus] as const]
        : [],
    ),
  );
}

/** What each terminal runs, or else the folder it was opened in, by terminal id. */
export function terminalDetails(
  sessions: ReadonlyArray<KnownTerminalSession>,
): ReadonlyMap<string, string> {
  return new Map(
    sessions.flatMap(({ target, state: { summary } }) => {
      if (!summary) return [];
      const program = summary.hasRunningSubprocess ? summary.programName : undefined;
      const folder = summary.cwd.split(/[\\/]/).findLast(Boolean) ?? summary.cwd;
      return [[target.terminalId, program ?? folder] as const];
    }),
  );
}

export const EMPTY_TERMINAL_BUFFER_STATE = Object.freeze<TerminalBufferState>({
  pid: null,
  supportsConditionalWrites: false,
  supportsSubmit: false,
  output: EMPTY_TERMINAL_OUTPUT_STATE,
  grid: null,
  sharing: null,
  status: "closed",
  error: null,
  updatedAt: null,
  version: 0,
  lifecycleVersion: 0,
  attachGeneration: 0,
  sessionGeneration: null,
  lastSequence: null,
});

export const EMPTY_TERMINAL_SESSION_STATE = Object.freeze<TerminalSessionState>({
  summary: null,
  pid: null,
  supportsConditionalWrites: false,
  supportsSubmit: false,
  output: EMPTY_TERMINAL_OUTPUT_STATE,
  grid: null,
  sharing: null,
  status: "closed",
  error: null,
  hasRunningSubprocess: false,
  updatedAt: null,
  version: 0,
  lifecycleVersion: 0,
  attachGeneration: 0,
  sessionGeneration: null,
  lastSequence: null,
});

let terminalAttachGeneration = 0;

/** A reinstalled attach stream must not reuse an old renderer's output cursor. */
export function nextTerminalAttachSeedState(): TerminalBufferState {
  return {
    ...EMPTY_TERMINAL_BUFFER_STATE,
    output: {
      ...EMPTY_TERMINAL_OUTPUT_STATE,
      generation: ++terminalAttachGeneration,
    },
  };
}

function nextSequence(current: number | null, sequence: number | undefined): number | null {
  if (sequence === undefined) return current;
  return current === null || sequence > current ? sequence : current;
}

function terminalBufferStateFromSnapshot(
  snapshot: TerminalSessionSnapshot,
  maxBufferBytes: number,
  current: TerminalBufferState = EMPTY_TERMINAL_BUFFER_STATE,
): TerminalBufferState {
  return {
    pid: snapshot.pid,
    supportsConditionalWrites: snapshot.supportsConditionalWrites === true,
    supportsSubmit: snapshot.supportsSubmit === true,
    output: resetOutput(current.output, snapshot, maxBufferBytes),
    grid: nextGrid(current.grid, snapshot),
    sharing: current.sharing,
    status: snapshot.status,
    error: snapshot.error ?? null,
    updatedAt: snapshot.updatedAt,
    version: current.version + 1,
    lifecycleVersion: current.lifecycleVersion,
    attachGeneration: current.attachGeneration + 1,
    sessionGeneration: snapshot.sessionGeneration ?? null,
    lastSequence: snapshot.sequence ?? null,
  };
}

function nextGrid(
  current: TerminalGrid | null,
  source: { readonly cols?: number | undefined; readonly rows?: number | undefined },
): TerminalGrid | null {
  if (source.cols === undefined || source.rows === undefined) return current;
  return current?.cols === source.cols && current.rows === source.rows
    ? current
    : { cols: source.cols, rows: source.rows };
}

function latestTimestamp(left: string | null, right: string | null): string | null {
  if (left === null) return right;
  if (right === null) return left;
  return Date.parse(left) >= Date.parse(right) ? left : right;
}

export function combineTerminalSessionState(
  summary: TerminalSummary | null,
  buffer: TerminalBufferState,
): TerminalSessionState {
  return {
    summary,
    pid: buffer.pid,
    supportsConditionalWrites: buffer.supportsConditionalWrites,
    supportsSubmit: buffer.supportsSubmit,
    output: buffer.output,
    grid: buffer.grid,
    sharing: buffer.sharing,
    status: buffer.version > 0 ? buffer.status : (summary?.status ?? buffer.status),
    error: buffer.error,
    hasRunningSubprocess: summary?.hasRunningSubprocess ?? false,
    updatedAt: latestTimestamp(summary?.updatedAt ?? null, buffer.updatedAt),
    version: buffer.version,
    lifecycleVersion: buffer.lifecycleVersion,
    attachGeneration: buffer.attachGeneration,
    sessionGeneration: buffer.sessionGeneration,
    lastSequence: buffer.lastSequence,
  };
}

export function applyTerminalAttachStreamEvent(
  current: TerminalBufferState,
  event: TerminalAttachStreamEvent,
  maxBufferBytes = DEFAULT_MAX_TERMINAL_BUFFER_BYTES,
): TerminalBufferState {
  switch (event.type) {
    case "snapshot": {
      current = { ...current, sharing: event.sharing ?? null };
      if (current.version === 0) {
        return terminalBufferStateFromSnapshot(event.snapshot, maxBufferBytes, current);
      }
      if (
        event.snapshot.incremental === true &&
        event.snapshot.sessionGeneration !== undefined &&
        current.sessionGeneration === event.snapshot.sessionGeneration
      ) {
        const alreadyApplied =
          event.snapshot.sequence !== undefined &&
          current.lastSequence !== null &&
          event.snapshot.sequence <= current.lastSequence;
        return {
          ...current,
          pid: event.snapshot.pid,
          supportsConditionalWrites: event.snapshot.supportsConditionalWrites === true,
          supportsSubmit: event.snapshot.supportsSubmit === true,
          output:
            !alreadyApplied && event.snapshot.history.length > 0
              ? appendOutput(current.output, event.snapshot.history, maxBufferBytes)
              : current.output,
          grid: nextGrid(current.grid, event.snapshot),
          status: event.snapshot.status,
          error: event.snapshot.error ?? null,
          updatedAt: event.snapshot.updatedAt,
          version: current.version + 1,
          attachGeneration: current.attachGeneration + 1,
          sessionGeneration: event.snapshot.sessionGeneration,
          lastSequence: nextSequence(current.lastSequence, event.snapshot.sequence),
        };
      }
      // A later full snapshot is a new server attachment, as after a socket reconnect or eviction.
      // It starts a new generation because viewers replay their measured grid once per generation.
      const reattached = {
        ...current,
        output: { ...current.output, generation: ++terminalAttachGeneration },
      };
      return {
        ...terminalBufferStateFromSnapshot(event.snapshot, maxBufferBytes, reattached),
        lifecycleVersion: current.lifecycleVersion + 1,
      };
    }
    case "restarted":
      return {
        ...terminalBufferStateFromSnapshot(event.snapshot, maxBufferBytes, current),
        lifecycleVersion: current.lifecycleVersion + 1,
      };
    case "output":
      if (
        event.sequence !== undefined &&
        current.lastSequence !== null &&
        event.sequence <= current.lastSequence
      ) {
        return current;
      }
      return {
        ...current,
        output: appendOutput(current.output, event.data, maxBufferBytes),
        status: current.status === "closed" ? "running" : current.status,
        error: null,
        version: current.version + 1,
        lastSequence: nextSequence(current.lastSequence, event.sequence),
      };
    case "cleared":
      return {
        ...current,
        output: clearOutput(current.output, maxBufferBytes, event.pendingControlSequence),
        error: null,
        version: current.version + 1,
        // Clear rotates the server's generation; drop the old token until the next snapshot.
        sessionGeneration: null,
        lastSequence: null,
      };
    case "exited":
      return {
        ...current,
        status: "exited",
        error: null,
        version: current.version + 1,
      };
    case "closed":
      return {
        ...current,
        status: "closed",
        sharing: null,
        error: null,
        version: current.version + 1,
        sessionGeneration: null,
        lastSequence: null,
      };
    case "error":
      return {
        ...current,
        status: "error",
        error: event.message,
        version: current.version + 1,
      };
    case "activity": {
      const grid = nextGrid(current.grid, event);
      const sharing = event.sharing === undefined ? current.sharing : event.sharing;
      if (
        grid === current.grid &&
        sharing?.lastInputDevice === current.sharing?.lastInputDevice &&
        sharing?.followingSize === current.sharing?.followingSize
      )
        return current;
      return { ...current, grid, sharing };
    }
  }
}

export function applyTerminalMetadataStreamEvent(
  current: ReadonlyArray<TerminalSummary>,
  event: TerminalMetadataStreamEvent,
): ReadonlyArray<TerminalSummary> {
  if (event.type === "snapshot") {
    return event.terminals;
  }
  if (event.type === "remove") {
    return current.filter(
      (terminal) =>
        terminal.threadId !== event.threadId || terminal.terminalId !== event.terminalId,
    );
  }
  const next = current.filter(
    (terminal) =>
      terminal.threadId !== event.terminal.threadId ||
      terminal.terminalId !== event.terminal.terminalId,
  );
  return [...next, event.terminal];
}

export function nativeTerminalsNeedingAttention(terminals: ReadonlyArray<TerminalSummary>): number {
  return terminals.filter(
    (terminal) =>
      terminal.status === "running" &&
      terminal.programStatus?.state === "blocked" &&
      readNativeTerminalId(terminal.terminalId) !== null,
  ).length;
}
