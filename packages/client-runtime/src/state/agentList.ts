import type { RaceStatus } from "@t3tools/contracts/swarm";
import type { TerminalProgramStatus } from "@t3tools/contracts/terminal";
import { redactSecrets } from "@t3tools/shared/redactSecrets";
import { workersAskingThere } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import { type Msg, msg } from "gt-i18n";

import type { EnvironmentThreadShell, PendingSubagentAsk } from "./models.ts";
import { needsYouReason, needsYouSince, planWaits, type NeedsYouThread } from "./needsYou.ts";
import {
  hasUnseenCompletion,
  resolveThreadListRowStatus,
  resolveThreadListStatus,
  type ThreadListStatus,
} from "./threadStatus.ts";

/** Top to bottom, as the list draws them. */
export const AGENT_LIST_STATES = ["needs-you", "done", "working", "idle"] as const;
export type AgentListState = (typeof AGENT_LIST_STATES)[number];

type AgentThreadInput = NeedsYouThread &
  Partial<Pick<EnvironmentThreadShell, "pendingSubagentAsk">> & {
    readonly terminalProgram?: Pick<TerminalProgramStatus, "state" | "message"> | undefined;
  };

/**
 * The section a thread's agent belongs in. A lost connection keeps the last known state: the
 * agent may still be running, and the row itself says that its machine is away.
 */
export function resolveAgentListState(
  thread: AgentThreadInput,
  input: {
    readonly woke?: boolean;
    readonly now?: string | undefined;
    readonly raceStatus?: RaceStatus | undefined;
    readonly goalNeedsPerson?: boolean | undefined;
  } = {},
): AgentListState {
  if (thread.terminalProgram?.state === "blocked" || needsYouReason(thread, input) !== null)
    return "needs-you";
  if (input.raceStatus === "working") return "working";
  const status = resolveThreadListRowStatus({ ...thread, connectionPhase: "connected" });
  switch (status) {
    case "limited":
      return thread.limitRecovery?.autoResume === true ? "working" : "idle";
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

const LINE = 240;
const CHILD_TITLE = 40;

/** The first line with text in it, cut for a row. */
export function firstTextLine(text: string | null | undefined, limit = LINE): string | null {
  const line = text
    ?.split(/\r?\n/)
    .find((candidate) => candidate.trim() !== "")
    ?.trim();
  if (!line) return null;
  return line.length > limit ? `${line.slice(0, limit).trimEnd()}…` : line;
}

function describeSubagentAsk({ title, kind, summary }: PendingSubagentAsk): string | Msg {
  const name = firstTextLine(title, CHILD_TITLE) ?? title;
  const asked = firstTextLine(summary) ?? summary;
  switch (kind) {
    case "command":
      return msg`${{ name }} wants to run ${{ command: asked }}`;
    case "user_input":
      return msg`${{ name }} asks: ${{ question: asked }}`;
    default:
      return msg`${{ name }} needs approval: ${{ request: asked }}`;
  }
}

/** `until` is a time still ahead, as people read it. */
export function describeUsageLimit(
  thread: Pick<AgentThreadInput, "limitRecovery" | "latestRun">,
  until: string | null,
): string | Msg {
  const recovery = thread.limitRecovery;
  if (recovery?.autoResume === true && recovery.runId === thread.latestRun?.runId) {
    return until === null
      ? msg("Usage limit reached. Continues by itself")
      : msg`Usage limit reached. Continues by itself after ${{ time: until }}`;
  }
  return until === null
    ? msg("Usage limit reached")
    : msg`Usage limit reached until ${{ time: until }}`;
}

/** What the person has to finish, from the newest wait that names it. A bare command names nothing. */
function waitedFor(tasks: AgentThreadInput["pendingBackgroundTasks"]): string | null {
  const [newest] = (tasks ?? [])
    .filter((task) => task.needsUserAction === true)
    .sort((a, b) => (b.needsUserActionAt ?? "").localeCompare(a.needsUserActionAt ?? ""));
  return newest === undefined || newest.kind === "command"
    ? null
    : firstTextLine(newest.description);
}

/** What the agent wants from the user, on one line. Null when it wants nothing. */
export function describeAgentRequest(
  thread: AgentThreadInput,
  limitUntil: string | null = null,
): string | Msg | null {
  const terminal = thread.terminalProgram;
  const terminalRequest =
    terminal?.state === "blocked"
      ? (firstTextLine(terminal.message) ?? msg("Needs input in the terminal"))
      : null;

  const status = resolveThreadListStatus({ ...thread, connectionPhase: "connected" });
  const request = thread.source?.pendingRuntimeRequest;
  // A subagent asks through its parent, whose own request summary is then absent.
  const summary = firstTextLine(request?.summary);
  const child = thread.pendingSubagentAsk;
  switch (status) {
    case "approval":
      if (request == null) {
        return child ? describeSubagentAsk(child) : msg("A subagent needs approval");
      }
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
          return msg("Wants to read files");
        default:
          return msg("Needs approval");
      }
    case "input":
      if (request == null) {
        return child ? describeSubagentAsk(child) : msg("A subagent asks a question");
      }
      return summary === null ? msg("Asks a question") : msg`Asks: ${{ question: summary }}`;
    case "action": {
      const computer = askedOnComputer(status, thread);
      if (computer !== undefined) return needsApprovalOn(computer);
      const work = waitedFor(thread.pendingBackgroundTasks);
      return work === null
        ? msg("Waits for something only you can do")
        : msg`Waits for you · ${{ work }}`;
    }
    case "request":
      return msg("A guest sent a message");
    case "failed": {
      const error = firstTextLine(redactSecrets(thread.runtime?.lastError ?? ""));
      return error === null ? msg("Stopped with an error") : msg`Stopped: ${{ error }}`;
    }
    case "limited":
      return describeUsageLimit(thread, limitUntil);
    case "ready":
      return terminalRequest ?? (planWaits(thread) ? msg("Plan ready. Start or change it") : null);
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
  /** Replaces the order by time in every section but Needs you. */
  readonly compare?: ((left: T, right: T) => number) | undefined;
}): ReadonlyArray<AgentListEntry<T>> {
  const previous = new Map(input.previous.map((row, index) => [row.key, { ...row, index }]));
  // Rows start where they were drawn, so the sort below meets a list that is nearly in order.
  const known = new Map(input.entries.map((entry) => [entry.key, entry]));
  const drawn = input.previous.flatMap(({ key }) => known.get(key) ?? []);
  const placed = [...drawn, ...input.entries.filter(({ key }) => !previous.has(key))].map(
    (entry) => {
      const before = previous.get(entry.key);
      if (before === undefined) return entry;
      if (input.hold) return { ...entry, state: before.state };
      const keepsPlace =
        entry.key === input.openKey &&
        entry.state === "idle" &&
        (before.state === "done" || before.state === "needs-you");
      return keepsPlace ? { ...entry, state: before.state } : entry;
    },
  );
  const inOrder = (a: AgentListEntry<T>, b: AgentListEntry<T>) =>
    (a.state === "needs-you" ? 0 : (input.compare?.(a.item, b.item) ?? 0)) ||
    (a.state === "needs-you" ? a.since - b.since : b.since - a.since) ||
    a.key.localeCompare(b.key);
  return AGENT_LIST_STATES.flatMap((state) =>
    placed
      .filter((entry) => entry.state === state)
      .sort((a, b) => {
        if (!input.hold) return inOrder(a, b);
        const left = previous.get(a.key)?.index ?? Number.POSITIVE_INFINITY;
        const right = previous.get(b.key)?.index ?? Number.POSITIVE_INFINITY;
        return left === right ? inOrder(a, b) : left - right;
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
    readonly pendingBackgroundTasks?: EnvironmentThreadShell["pendingBackgroundTasks"] | undefined;
  },
  state: AgentListState,
): number {
  if (state === "needs-you") return needsYouSince(thread);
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
