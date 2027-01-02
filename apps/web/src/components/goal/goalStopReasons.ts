import type { Goal } from "@t3tools/contracts/goal";
import { msg, type Msg } from "gt-react";

export type GoalPauseReason = NonNullable<Goal["pauseReason"]>;
export type GoalStopReason = NonNullable<Goal["stopReason"]>;

export const goalStopReasons = {
  time: msg("Time limit"),
  turns: msg("Turn limit"),
  tokens: msg("Token limit"),
  "no-progress": msg("No progress"),
  "agent-failed": msg("The agent failed"),
  "no-reviewer": msg("No agent could decide"),
  changed: msg("Changed since it was reached"),
  person: msg("You stopped it"),
  "chat-closed": msg("The chat was closed"),
} satisfies Record<GoalStopReason, string | Msg>;

export const goalPauseReasons = {
  "turn-stopped": msg("The turn was stopped"),
  restart: msg("Fox restarted before you answered"),
} satisfies Record<GoalPauseReason, string | Msg>;
