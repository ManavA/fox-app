import type { RaceStatus } from "@t3tools/contracts/swarm";

import type { EnvironmentThreadShell } from "./models.ts";
import { effectiveSnoozed } from "./threadSettled.ts";
import { resolveThreadListRowStatus, type ThreadListRowStatusInput } from "./threadStatus.ts";
import { workersAskingThere } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";

export type NeedsYouReason =
  | "permission"
  | "question"
  | "guest"
  | "goal"
  | "choice"
  | "plan"
  | "limit"
  | "failed";

export type NeedsYouThread = ThreadListRowStatusInput &
  Partial<
    Pick<
      EnvironmentThreadShell,
      | "limitRecovery"
      | "interactionMode"
      | "hasActionableProposedPlan"
      | "settledOverride"
      | "updatedAt"
      | "snoozedUntil"
      | "snoozedAt"
    >
  >;

/** The plan is written and nothing runs until the person starts or changes it. */
export function planWaits(
  thread: Pick<NeedsYouThread, "interactionMode" | "hasActionableProposedPlan" | "latestRun">,
): boolean {
  return (
    thread.interactionMode === "plan" &&
    thread.hasActionableProposedPlan === true &&
    thread.latestRun?.status === "completed"
  );
}

/**
 * Why a chat needs the person, or null. The list, the alert, the key to the next chat and the
 * count all ask here, so they can never disagree.
 */
export function needsYouReason(
  thread: NeedsYouThread,
  input: {
    /** Leave it out where a snoozed chat cannot appear. */
    readonly now?: string | undefined;
    readonly raceStatus?: RaceStatus | undefined;
    /** The chat's goal ended without being reached, and the person has not answered that yet. */
    readonly goalNeedsPerson?: boolean | undefined;
  },
): NeedsYouReason | null {
  const status = resolveThreadListRowStatus({ ...thread, connectionPhase: "connected" });
  switch (status) {
    case "approval":
      return "permission";
    case "input":
      return "question";
    case "action":
      return workersAskingThere(thread.pendingBackgroundTasks ?? []).length > 0
        ? "permission"
        : "question";
    case "request":
      return "guest";
  }
  if (input.raceStatus !== undefined) return input.raceStatus === "choose" ? "choice" : null;
  // Put away or put off: only the requests above bring a chat back.
  if (thread.settledOverride === "settled") return null;
  if (input.now !== undefined && effectiveSnoozed(thread, { now: input.now })) return null;
  if (input.goalNeedsPerson === true && (status === "ready" || status === "failed")) return "goal";
  switch (status) {
    case "failed":
      return sawUndatedFailure(thread) ? null : "failed";
    case "limited":
      return thread.limitRecovery?.autoResume === true ? null : "limit";
    case "ready":
      return planWaits(thread) ? "plan" : null;
    default:
      return null;
  }
}

/** A failure outside a run has no time of its own, so the last change of the chat stands in. */
function sawUndatedFailure(thread: NeedsYouThread): boolean {
  if (thread.latestRun?.status === "failed") return false;
  const changedAt = Date.parse(thread.runtime?.updatedAt ?? thread.updatedAt ?? "");
  return Date.parse(thread.lastVisitedAt ?? "") >= changedAt;
}

/** When the chat began to wait for the person, epoch milliseconds. */
export function needsYouSince(
  thread: Pick<EnvironmentThreadShell, "latestRun" | "updatedAt"> &
    Pick<NeedsYouThread, "source" | "pendingBackgroundTasks">,
): number {
  const asked = thread.source?.pendingRuntimeRequest?.createdAt;
  if (asked !== undefined) return asked.epochMilliseconds;
  const waits = (thread.pendingBackgroundTasks ?? []).flatMap((task) =>
    task.needsUserAction === true && task.needsUserActionAt
      ? [Date.parse(task.needsUserActionAt)]
      : [],
  );
  if (waits.length > 0) return Math.min(...waits);
  const run = thread.latestRun;
  return Date.parse(run?.completedAt ?? run?.requestedAt ?? thread.updatedAt);
}
