import type { ThreadListStatus } from "@t3tools/client-runtime/state/thread-status";
import { needsApprovalOn } from "@t3tools/client-runtime/state/agent-list";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { type TerminalSummary } from "@t3tools/contracts/terminal";
import { msg, type M } from "gt-react";
import { goalStopReasons, type GoalStopReason } from "../components/goal/goalStopReasons";

export type AttentionReason = "permission" | "question" | "auth" | "goal" | "failed";

export function chatAttentionReason(status: ThreadListStatus): AttentionReason | null {
  switch (status) {
    case "approval":
      return "permission";
    case "input":
    case "action":
      return "question";
    case "failed":
      return status;
    default:
      return null;
  }
}

type AttentionTerminal = Pick<TerminalSummary, "terminalId" | "status"> & {
  readonly programStatus?: Pick<NonNullable<TerminalSummary["programStatus"]>, "state" | "kind">;
  readonly finishedCommand?: Pick<
    NonNullable<TerminalSummary["finishedCommand"]>,
    "exitCode" | "finishedAt"
  >;
  readonly notice?: Pick<NonNullable<TerminalSummary["notice"]>, "kind" | "at">;
};

export function terminalAttention(terminal: AttentionTerminal, seenAt: number) {
  if (terminal.status !== "running") return null;
  if (terminal.programStatus?.state === "blocked") {
    return { reason: terminal.programStatus.kind ?? "question" } as const;
  }
  const command = terminal.finishedCommand;
  const failedAt = Math.max(
    command && command.exitCode !== null && command.exitCode !== 0 ? command.finishedAt : 0,
    terminal.notice?.kind === "error" ? terminal.notice.at : 0,
  );
  return failedAt > seenAt ? { reason: "failed" as const, failedAt } : null;
}

/**
 * What only a person can allow stays first; then the question that holds up the most other work.
 * Equal ones keep their order.
 */
export function orderAttention<T extends { readonly reason: AttentionReason }>(
  entries: ReadonlyArray<{ readonly item: T; readonly holdsUp: number }>,
): ReadonlyArray<T> {
  const rank = ({ reason }: T) =>
    reason === "permission" || reason === "auth" ? 0 : reason === "question" ? 1 : 2;
  return entries
    .toSorted((a, b) => rank(a.item) - rank(b.item) || b.holdsUp - a.holdsUp)
    .map(({ item }) => item);
}

type LineageThread = Pick<OrchestrationV2ThreadShell, "id" | "lineage">;
/** How many chats above this one wait for its result. */
export function waitingAbove(
  thread: LineageThread,
  threads: ReadonlyMap<ThreadId, LineageThread>,
): number {
  const seen = new Set<ThreadId>([thread.id]);
  let current: LineageThread | undefined = thread;
  while (current?.lineage.relationshipToParent === "subagent") {
    const parentId: ThreadId | null = current.lineage.parentThreadId;
    if (parentId === null || seen.has(parentId)) break;
    seen.add(parentId);
    current = threads.get(parentId);
  }
  return seen.size - 1;
}

/** `computer` is the other one, where a worker of this chat asks. */
export function attentionReasonLabel(
  reason: AttentionReason,
  name: string,
  m: M,
  computer?: string,
  stopReason?: GoalStopReason | null,
): string {
  if (computer !== undefined) return m(needsApprovalOn(computer));
  switch (reason) {
    case "permission":
      return m(msg`${{ name }} asks for permission`);
    case "question":
      return m(msg`${{ name }} has a question`);
    case "auth":
      return m(msg`${{ name }} needs you to sign in`);
    case "goal":
      if (!stopReason) return m(msg("Goal not reached"));
      return stopReason === "changed"
        ? m(msg("Goal changed since it was reached"))
        : m(msg`Goal not reached: ${{ reason: m(goalStopReasons[stopReason]) }}`);
    case "failed":
      return m(msg`${{ name }} failed`);
  }
}
