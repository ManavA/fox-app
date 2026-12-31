import { attentionSoundName } from "@t3tools/shared/attentionTones";
import type {
  RelayAgentActivityAggregateRow,
  RelayAgentActivityAggregateState,
  RelayAgentAwarenessPreferences,
} from "@t3tools/contracts/relay";
import { alertBody } from "./agentActivityPayloads.ts";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";

export interface AgentActivityAlert {
  readonly title: string;
  readonly body: string;
  readonly quiet?: true;
  readonly sound?: string;
}

const TERMINAL_NOTIFICATION_FRESHNESS_MS = 2 * 60 * 1_000;

function isFreshTerminalNotification(updatedAt: string, nowMs: number): boolean {
  const timestamp = Option.getOrNull(DateTime.make(updatedAt));
  return (
    timestamp !== null && nowMs - timestamp.epochMilliseconds <= TERMINAL_NOTIFICATION_FRESHNESS_MS
  );
}

type TransitionInput = {
  readonly previousAggregate: Pick<RelayAgentActivityAggregateState, "activities"> | null;
  readonly nextAggregate: RelayAgentActivityAggregateState;
  readonly preferences: RelayAgentAwarenessPreferences | null;
};

function rowKey(row: RelayAgentActivityAggregateRow): string {
  return JSON.stringify([row.environmentId, row.threadId]);
}

export function rowPhasesChanged(
  previousAggregate: RelayAgentActivityAggregateState,
  nextAggregate: RelayAgentActivityAggregateState,
): boolean {
  if (previousAggregate.activities.length !== nextAggregate.activities.length) return true;
  const previousPhases = new Map(
    previousAggregate.activities.map((row) => [rowKey(row), row.phase]),
  );
  return nextAggregate.activities.some((row) => previousPhases.get(rowKey(row)) !== row.phase);
}

export function isAttentionPhase(phase: string): boolean {
  return phase === "waiting_for_approval" || phase === "waiting_for_input";
}

function modeForPhase(preferences: RelayAgentAwarenessPreferences | null, phase: string) {
  const modes = preferences?.alertModes;
  if (!modes) return "sound";
  if (isAttentionPhase(phase)) return modes.needsYouAlert;
  if (phase === "completed") return modes.doneAlert;
  if (phase === "failed") return modes.failedAlert;
  return "off";
}

export function isQuietAgentAlert(
  preferences: RelayAgentAwarenessPreferences | null,
  phase: string,
) {
  return modeForPhase(preferences, phase) === "quiet";
}

export function agentAlertSound(preferences: RelayAgentAwarenessPreferences | null, phase: string) {
  if (!preferences?.alertModes || modeForPhase(preferences, phase) !== "sound") return undefined;
  if (isAttentionPhase(phase)) return attentionSoundName("input");
  return attentionSoundName(phase === "failed" ? "failed" : "completion");
}

function alertAllowedForPhase(
  preferences: RelayAgentAwarenessPreferences | null,
  phase: string,
): boolean {
  if (modeForPhase(preferences, phase) === "off") return false;
  if (preferences === null) return true;
  switch (phase) {
    case "waiting_for_approval":
      return preferences.notifyOnApproval;
    case "waiting_for_input":
      return preferences.notifyOnInput;
    case "completed":
      return preferences.notifyOnCompletion;
    case "failed":
      return preferences.notifyOnFailure;
    default:
      return false;
  }
}

// A missing baseline is a replay, not a transition that should buzz the phone.
export function attentionTransitionRows(input: TransitionInput) {
  if (input.previousAggregate === null) return [];
  const previouslyAttention = new Set(
    input.previousAggregate.activities.filter((row) => isAttentionPhase(row.phase)).map(rowKey),
  );
  return input.nextAggregate.activities.filter(
    (row) =>
      isAttentionPhase(row.phase) &&
      !previouslyAttention.has(rowKey(row)) &&
      alertAllowedForPhase(input.preferences, row.phase),
  );
}

function newlyTerminalRows(
  previousAggregate: TransitionInput["previousAggregate"],
  nextAggregate: RelayAgentActivityAggregateState,
  includeUnobserved = false,
): ReadonlyArray<RelayAgentActivityAggregateRow> {
  if (previousAggregate === null) return [];
  const previousPhases = new Map(
    previousAggregate.activities.map((row) => [rowKey(row), row.phase]),
  );
  return nextAggregate.activities.filter((row) => {
    if (row.phase !== "completed" && row.phase !== "failed") return false;
    const previousPhase = previousPhases.get(rowKey(row));
    return (
      (includeUnobserved || previousPhase !== undefined) &&
      previousPhase !== "completed" &&
      previousPhase !== "failed"
    );
  });
}

export function terminalTransitionRows(
  input: TransitionInput & { readonly nowMs: number; readonly includeUnobserved?: boolean },
) {
  return newlyTerminalRows(
    input.previousAggregate,
    input.nextAggregate,
    input.includeUnobserved,
  ).filter((row) => {
    return (
      alertAllowedForPhase(input.preferences, row.phase) &&
      isFreshTerminalNotification(row.updatedAt, input.nowMs)
    );
  });
}

export function alertForActivityRows(
  rows: ReadonlyArray<RelayAgentActivityAggregateRow>,
  preferences: RelayAgentAwarenessPreferences | null = null,
): AgentActivityAlert | null {
  const first = rows[0];
  if (!first) return null;
  const sounding = rows.find(({ phase }) => !isQuietAgentAlert(preferences, phase));
  const sound = sounding && agentAlertSound(preferences, sounding.phase);
  const audio = sounding ? (sound ? { sound } : {}) : { quiet: true as const };
  if (rows.length === 1) {
    return {
      title: first.threadTitle,
      body: alertBody(first),
      ...audio,
    };
  }
  return {
    title: `${rows.length} agents ${isAttentionPhase(first.phase) ? "need attention" : "finished"}`,
    body: rows.map((row) => row.threadTitle).join(", "),
    ...audio,
  };
}

export function alertForAttentionTransition(input: TransitionInput): AgentActivityAlert | null {
  return alertForActivityRows(attentionTransitionRows(input), input.preferences);
}

export function alertForNewlyTerminal(
  input: TransitionInput & { readonly nowMs: number; readonly includeUnobserved?: boolean },
): AgentActivityAlert | null {
  return alertForActivityRows(terminalTransitionRows(input), input.preferences);
}

/**
 * Without a delivered baseline, only the row that was just published is known to be a new result;
 * the others may have alerted already.
 */
export function alertForFirstResult(
  input: Omit<TransitionInput, "previousAggregate"> & {
    readonly nowMs: number;
    readonly isPublished: (row: RelayAgentActivityAggregateRow) => boolean;
  },
): AgentActivityAlert | null {
  return alertForNewlyTerminal({
    previousAggregate: { activities: [] },
    nextAggregate: {
      ...input.nextAggregate,
      activities: input.nextAggregate.activities.filter(input.isPublished),
    },
    preferences: input.preferences,
    nowMs: input.nowMs,
    includeUnobserved: true,
  });
}

export function alertForTerminalAggregate(input: {
  readonly aggregate: RelayAgentActivityAggregateState | null;
  readonly preferences: RelayAgentAwarenessPreferences | null;
}): AgentActivityAlert | null {
  const row = input.aggregate?.activities[0];
  if (!row || (row.phase !== "completed" && row.phase !== "failed")) return null;
  return alertAllowedForPhase(input.preferences, row.phase)
    ? alertForActivityRows([row], input.preferences)
    : null;
}

export function shouldAlertForActivity(input: {
  readonly phase: RelayAgentActivityAggregateRow["phase"];
  readonly updatedAt: string;
  readonly preferences: RelayAgentAwarenessPreferences | null;
  readonly nowMs: number;
}): boolean {
  return (
    input.preferences?.notificationsEnabled === true &&
    alertAllowedForPhase(input.preferences, input.phase) &&
    ((input.phase !== "completed" && input.phase !== "failed") ||
      isFreshTerminalNotification(input.updatedAt, input.nowMs))
  );
}
