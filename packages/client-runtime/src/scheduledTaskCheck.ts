import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  ScheduledTaskGateWhen,
  type ScheduledTask,
  type ScheduledTaskCheckResult,
  type ScheduledTaskTryCheckInput,
} from "@t3tools/contracts/scheduledTask";
import { msg, mSource, type Msg } from "gt-i18n";

export const SCHEDULED_TASK_GATE_WHEN = ScheduledTaskGateWhen.literals;

export const SCHEDULED_TASK_GATE_WHEN_LABELS: Record<ScheduledTaskGateWhen, string | Msg> = {
  succeeds: msg("Each time the check succeeds"),
  changed: msg("Only when its output changed"),
};

export const savedGateWhen = (task: Pick<ScheduledTask, "gateWhen"> | null | undefined) =>
  task?.gateWhen ?? "succeeds";

/** The check runs in the chat's folder, else the chosen one; a new copy does not exist yet. */
export const tryCheckInput = (draft: {
  readonly gateScript: string;
  readonly projectId: ScheduledTaskTryCheckInput["projectId"];
  readonly threadId: ThreadId | null;
  readonly folder: string | null;
}): ScheduledTaskTryCheckInput => ({
  gateScript: draft.gateScript.trim(),
  projectId: draft.projectId,
  threadId: draft.threadId,
  workspaceStrategy:
    draft.folder === null || draft.folder.trim() === ""
      ? { type: "root" }
      : { type: "existing_worktree", worktreePath: draft.folder.trim() },
});

export function checkResultTitle(
  result: Pick<ScheduledTaskCheckResult, "outcome" | "exitCode">,
  resolve: (message: string | Msg) => string = mSource,
): string {
  switch (result.outcome) {
    case "passed":
      return resolve(msg("The agent would start"));
    case "nothing_to_do":
      return resolve(msg`Nothing to do (exit code ${{ exitCode: String(result.exitCode) }})`);
    case "failed":
      return resolve(msg("Check failed"));
  }
}
