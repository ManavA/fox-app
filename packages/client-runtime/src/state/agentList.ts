import type { RaceStatus } from "@t3tools/contracts/swarm";
import type { TerminalProgramStatus } from "@t3tools/contracts/terminal";
import { workersAskingThere } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import { shortLine } from "@t3tools/shared/stepSubjects";
import { type Msg, msg } from "gt-i18n";

import type { EnvironmentThreadShell } from "./models.ts";
import {
  hasUnseenCompletion,
  resolveThreadListRowStatus,
  resolveThreadListStatus,
  type ThreadListRowStatusInput,
  type ThreadListStatus,
} from "./threadStatus.ts";

/** Top to bottom, as the list draws them. */
export const AGENT_LIST_STATES = ["needs-you", "done", "working", "idle"] as const;
export type AgentListState = (typeof AGENT_LIST_STATES)[number];

type AgentThreadInput = ThreadListRowStatusInput &
  Partial<Pick<EnvironmentThreadShell, "limitRecovery">> & {
    readonly terminalProgram?: Pick<TerminalProgramStatus, "state" | "message"> | undefined;
  };

/**
 * The section a thread's agent belongs in. A lost connection keeps the last known state: the
 * agent may still be running, and the row itself says that its machine is away.
 */
export function resolveAgentListState(
  thread: AgentThreadInput,
  input: { readonly woke?: boolean; readonly raceStatus?: RaceStatus | undefined } = {},
): AgentListState {
  if (input.raceStatus !== undefined)
    return input.raceStatus === "working" ? "working" : "needs-you";
  if (thread.terminalProgram?.state === "blocked") return "needs-you";
  const status = resolveThreadListRowStatus({ ...thread, connectionPhase: "connected" });
  switch (status) {
    case "approval":
    case "input":
    case "action":
    case "request":
    case "failed":
      return "needs-you";
    case "limited":
      if (thread.limitRecovery?.autoResume !== true) return "needs-you";
      return "working";
    case "preparing":
    case "working":
    case "waiting":
      return "working";
    default:
      return input.woke === true || hasUnseenCompletion(thread) ? "done" : "idle";
  }
}

export const needsApprovalOn = (computer: string) => msg`Needs your approval on ${{ computer }}`;

/** The other computer where a worker waits for an approval, when that is what the chat waits for. */
export const askedOnComputer = (
  status: ThreadListStatus,
  thread: Pick<AgentThreadInput, "pendingBackgroundTasks">,
): string | undefined =>
  status === "action"
    ? workersAskingThere(thread.pendingBackgroundTasks ?? [])[0]?.label
    : undefined;

/** What the agent wants from the user, on one line. Null when it wants nothing. */
export function describeAgentRequest(
  thread: AgentThreadInput,
  /** Words for a time in the future, null for one that is past. */
  timeOf?: (iso: string) => string | null,
): string | Msg | null {
  const terminal = thread.terminalProgram;
  const terminalRequest =
    terminal?.state === "blocked"
      ? terminal.message?.trim().split(/\r?\n/, 1)[0]?.slice(0, 240) ||
        msg("Needs input in the terminal")
      : null;

  const status = resolveThreadListStatus({ ...thread, connectionPhase: "connected" });
  const request = thread.source?.pendingRuntimeRequest;
  // A subagent asks through its parent, whose own request summary is then absent.
  const summary = request?.summary?.trim() || null;
  switch (status) {
    case "approval":
      if (request == null) return msg("A subagent needs approval");
      if (summary !== null && request.kind === "command") {
        return msg`Wants to run ${{ command: summary }}`;
      }
      if (summary !== null) return msg`Needs approval: ${{ request: summary }}`;
      switch (request.kind) {
        case "command":
          return msg("Wants to run a command");
        case "file-change":
          return msg("Wants to change files");
        case "file-read":
          return msg("Wants to read a file");
        default:
          return msg("Needs approval");
      }
    case "input":
      if (request == null) return msg("A subagent asks a question");
      return summary === null ? msg("Asks a question") : msg`Asks: ${{ question: summary }}`;
    case "action": {
      const computer = askedOnComputer(status, thread);
      return computer === undefined
        ? msg("Waits for something only you can do")
        : needsApprovalOn(computer);
    }
    case "request":
      return msg("A guest sent a message");
    case "failed": {
      const error = shortLine(thread.runtime?.lastError, 160);
      return error === undefined ? msg("Stopped with an error") : msg`Stopped: ${{ error }}`;
    }
    case "limited": {
      const recovery = thread.limitRecovery;
      const continues = recovery?.autoResume === true && recovery.runId === thread.latestRun?.runId;
      const at = continues ? recovery.resetAt : thread.runtime?.usageLimitResetAt;
      const time = at == null ? null : (timeOf?.(at) ?? null);
      if (recovery?.autoResume === true)
        return time === null
          ? msg("Usage limit reached. Continues by itself")
          : msg`Usage limit reached. Continues at ${{ time }}`;
      return time === null
        ? msg("Usage limit reached")
        : msg`Usage limit reached. Resets at ${{ time }}`;
    }
    default:
      return terminalRequest;
  }
}

export interface AgentListEntry<T> {
  readonly key: string;
  readonly state: AgentListState;
  /** When the row entered its state, epoch milliseconds. */
  readonly since: number;
  readonly item: T;
}

export type AgentListPlacement = ReadonlyArray<{
  readonly key: string;
  readonly state: AgentListState;
}>;

/**
 * Needs you puts the longest wait first, so a new request never moves the row about to be clicked.
 * `hold` keeps known rows where `previous` drew them. `openKey` keeps its section once seen.
 */
export function placeAgentList<T>(input: {
  readonly entries: ReadonlyArray<AgentListEntry<T>>;
  readonly previous: AgentListPlacement;
  readonly hold: boolean;
  readonly openKey: string | null;
}): ReadonlyArray<AgentListEntry<T>> {
  const previous = new Map(input.previous.map((row, index) => [row.key, { ...row, index }]));
  const placed = input.entries.map((entry) => {
    const before = previous.get(entry.key);
    if (before === undefined) return entry;
    if (input.hold) return { ...entry, state: before.state };
    const keepsPlace =
      entry.key === input.openKey &&
      entry.state === "idle" &&
      (before.state === "done" || before.state === "needs-you");
    return keepsPlace ? { ...entry, state: before.state } : entry;
  });
  const byTime = (a: AgentListEntry<T>, b: AgentListEntry<T>) =>
    (a.state === "needs-you" ? a.since - b.since : b.since - a.since) || a.key.localeCompare(b.key);
  return AGENT_LIST_STATES.flatMap((state) =>
    placed
      .filter((entry) => entry.state === state)
      .sort((a, b) => {
        if (!input.hold) return byTime(a, b);
        const left = previous.get(a.key)?.index ?? Number.POSITIVE_INFINITY;
        const right = previous.get(b.key)?.index ?? Number.POSITIVE_INFINITY;
        return left === right ? byTime(a, b) : left - right;
      }),
  );
}

/** The next row that needs the user, in list order and around the end. */
export function nextAgentNeedingYou(
  placement: AgentListPlacement,
  currentKey: string | null,
): string | null {
  const waiting = placement.filter((row) => row.state === "needs-you");
  const current = waiting.findIndex((row) => row.key === currentKey);
  return waiting[(current + 1) % waiting.length]?.key ?? null;
}

/** When the thread entered its state, for ordering. */
export function agentStateSince(
  thread: Pick<EnvironmentThreadShell, "latestRun" | "updatedAt"> & {
    readonly source?: Pick<EnvironmentThreadShell["source"], "pendingRuntimeRequest"> | undefined;
  },
  state: AgentListState,
): number {
  const asked = thread.source?.pendingRuntimeRequest?.createdAt;
  if (state === "needs-you" && asked !== undefined) return asked.epochMilliseconds;
  const run = thread.latestRun;
  const at =
    state === "working"
      ? (run?.startedAt ?? run?.requestedAt)
      : (run?.completedAt ?? run?.requestedAt);
  return Date.parse(at ?? thread.updatedAt);
}

/** Subagents worth a row under their parent: those at work and those that ask for something. */
export function activeSubagentsByParent<
  T extends Pick<EnvironmentThreadShell, "environmentId" | "lineage"> & AgentThreadInput,
>(
  threads: ReadonlyArray<T>,
  keyOf: (environmentId: T["environmentId"], threadId: string) => string,
): ReadonlyMap<string, ReadonlyArray<T>> {
  const byParent = new Map<string, T[]>();
  for (const thread of threads) {
    const { parentThreadId, relationshipToParent } = thread.lineage;
    if (relationshipToParent !== "subagent" || parentThreadId === null) continue;
    const status = resolveThreadListStatus({ ...thread, connectionPhase: "connected" });
    if (status === "ready" || status === "failed" || status === "limited") continue;
    const key = keyOf(thread.environmentId, parentThreadId);
    const siblings = byParent.get(key);
    if (siblings) siblings.push(thread);
    else byParent.set(key, [thread]);
  }
  return byParent;
}
