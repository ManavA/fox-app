import type { ThreadListStatus } from "@t3tools/client-runtime/state/thread-status";
import { needsApprovalOn } from "@t3tools/client-runtime/state/agent-list";
import { type TerminalSummary } from "@t3tools/contracts/terminal";
import { msg, type M } from "gt-react";

export type AttentionReason = "permission" | "question" | "auth" | "failed";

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

/** `computer` is the other one, where a worker of this chat asks. */
export function attentionReasonLabel(
  reason: AttentionReason,
  name: string,
  m: M,
  computer?: string,
): string {
  if (computer !== undefined) return m(needsApprovalOn(computer));
  switch (reason) {
    case "permission":
      return m(msg`${{ name }} asks for permission`);
    case "question":
      return m(msg`${{ name }} has a question`);
    case "auth":
      return m(msg`${{ name }} needs you to sign in`);
    case "failed":
      return m(msg`${{ name }} failed`);
  }
}
