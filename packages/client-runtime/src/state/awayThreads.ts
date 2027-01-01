import { visibleThreadPullRequests } from "@t3tools/shared/threadPullRequests";
import * as DateTime from "effect/DateTime";
import type { EnvironmentThreadShell } from "./models.ts";
import { resolveThreadRequest } from "./threadStatus.ts";

const AWAY_MIN_MS = 30 * 60_000;

interface AwayWindow {
  readonly since: number;
  readonly until: number;
}
export interface FoxActivity {
  readonly lastUsedAt: number;
  readonly window: AwayWindow | null;
}
export function advanceFoxActivity(previous: FoxActivity | null, now: number): FoxActivity {
  if (previous !== null && now <= previous.lastUsedAt) {
    // A corrected clock would otherwise hold every later window back until it catches up.
    return previous.lastUsedAt - now >= AWAY_MIN_MS ? { lastUsedAt: now, window: null } : previous;
  }
  return {
    lastUsedAt: now,
    window:
      previous !== null && now - previous.lastUsedAt >= AWAY_MIN_MS
        ? { since: previous.lastUsedAt, until: now }
        : (previous?.window ?? null),
  };
}

export type AwayStatus = "answer" | "failed" | "ready" | "done";
interface AwayCandidate {
  readonly key: string;
  /** How far the computer's clock runs ahead of this device's, which timed the window. */
  readonly clockOffsetMs?: number | undefined;
  readonly requestedAt?: string | null | undefined;
  readonly completedAt?: string | null | undefined;
  readonly visitedAt?: string | null | undefined;
  readonly failed?: boolean | undefined;
  readonly readyToMerge?: boolean | undefined;
}
export function selectAwayThreads<T extends AwayCandidate>(
  candidates: ReadonlyArray<T>,
  window: AwayWindow | null,
): ReadonlyArray<T & { readonly status: AwayStatus; readonly at: number }> {
  if (window === null) return [];
  return candidates
    .flatMap<T & { readonly status: AwayStatus; readonly at: number }>((candidate) => {
      const requested = Date.parse(candidate.requestedAt ?? "");
      const completed = Date.parse(candidate.completedAt ?? "");
      const visited = Date.parse(candidate.visitedAt ?? "");
      const offset = candidate.clockOffsetMs ?? 0;
      const isNew = (at: number) =>
        at > window.since + offset && at <= window.until + offset && !(visited >= at);
      return isNew(requested)
        ? [{ ...candidate, status: "answer", at: requested }]
        : isNew(completed)
          ? [
              {
                ...candidate,
                status: candidate.failed ? "failed" : candidate.readyToMerge ? "ready" : "done",
                at: completed,
              },
            ]
          : [];
    })
    .sort((a, b) => b.at - a.at || a.key.localeCompare(b.key));
}

export function awayThreadCandidate(
  thread: EnvironmentThreadShell,
  key: string,
  localVisit?: string,
) {
  const run = thread.latestRun;
  const failed = run?.status === "failed" || thread.runtime?.status === "failed";
  const completed = run?.status === "completed" && thread.source.latestRunQuiet !== true;
  const request = resolveThreadRequest(thread);
  const recordedRequest = thread.source.pendingRuntimeRequest;
  const requestedAt =
    request === "input" || request === "action"
      ? (thread.pendingUserInputAt ?? null)
      : request === "approval" &&
          thread.hasPendingApprovals &&
          recordedRequest !== null &&
          recordedRequest.kind !== "user_input"
        ? DateTime.formatIso(recordedRequest.createdAt)
        : null;
  const readyToMerge = visibleThreadPullRequests(thread.pullRequests).some(
    ({ snapshot }) =>
      snapshot?.state === "open" &&
      !snapshot.isDraft &&
      snapshot.mergeability === "mergeable" &&
      snapshot.checksState === "passing" &&
      snapshot.reviewDecision !== "changes-requested" &&
      snapshot.reviewDecision !== "review-required" &&
      snapshot.rebaseRequired !== true,
  );
  // Only servers that keep no visits leave the word to this device.
  const visitedAt = thread.lastVisitedAt === undefined ? localVisit : thread.lastVisitedAt;
  return {
    key,
    requestedAt,
    completedAt: completed || failed ? (run?.completedAt ?? thread.runtime?.updatedAt) : null,
    visitedAt,
    failed,
    readyToMerge,
  };
}
