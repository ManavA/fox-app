import type { RaceStatus } from "@t3tools/contracts/swarm";

import type { EnvironmentThreadShell } from "./models.ts";
import { effectiveSnoozed } from "./threadSettled.ts";
import {
  resolveThreadListRowStatus,
  resolveThreadRequest,
  type ThreadListRowStatusInput,
  type ThreadListStatusInput,
} from "./threadStatus.ts";
import {
  firstWaitAt,
  workersAskingThere,
} from "@t3tools/shared/orchestrationV2PendingBackgroundWork";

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
    /** The person stopped the last run, so nothing it left behind is news. */
    readonly stopped?: boolean | undefined;
    /** The chat's goal ended without being reached, and the person has not answered that yet. */
    readonly goalNeedsPerson?: boolean | undefined;
  },
): NeedsYouReason | null {
  // A put off chat stays out until its time; `effectiveSnoozed` knows what may wake it earlier.
  if (input.now !== undefined && effectiveSnoozed(thread, { now: input.now })) return null;
  switch (resolveThreadRequest(thread)) {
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
  if (input.stopped === true) return null;
  const status = resolveThreadListRowStatus({ ...thread, connectionPhase: "connected" });
  const putAway = thread.settledOverride === "settled";
  // The run ended on a tool call that only the person can allow.
  if (status === "action" && !putAway) return "question";
  if (input.raceStatus !== undefined) return input.raceStatus === "choose" ? "choice" : null;
  if (putAway) return null;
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

/** When the chat began to wait for the person, epoch milliseconds. Undefined when nobody knows. */
export function needsYouSince(
  thread: Pick<EnvironmentThreadShell, "latestRun" | "updatedAt"> &
    Partial<ThreadListStatusInput> &
    Partial<Pick<EnvironmentThreadShell, "pendingSubagentAskedAt" | "pendingGuestMessageAt">>,
): number | undefined {
  const asked = thread.source?.pendingRuntimeRequest;
  const at = (time: string | undefined) => (time === undefined ? undefined : Date.parse(time));
  switch (resolveThreadRequest(thread)) {
    case "approval":
      return thread.hasPendingApprovals === true
        ? asked?.createdAt.epochMilliseconds
        : at(thread.pendingSubagentAskedAt);
    case "input":
    case "action":
      if (asked?.kind === "user_input") return asked.createdAt.epochMilliseconds;
      return at(firstWaitAt(thread.pendingBackgroundTasks) ?? thread.pendingSubagentAskedAt);
    case "request":
      return at(thread.pendingGuestMessageAt);
  }
  const run = thread.latestRun;
  return Date.parse(run?.completedAt ?? run?.requestedAt ?? thread.updatedAt);
}
