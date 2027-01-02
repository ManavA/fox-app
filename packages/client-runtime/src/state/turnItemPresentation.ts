import {
  ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
  RESTART_CONTINUED_SUMMARY,
  RESTART_CUT_NOTICE,
  RESTART_STOPPED_WORK_SUMMARY,
  UPDATE_CONTINUED_SUMMARY,
} from "@t3tools/contracts/orchestrationV2";

import type { ThreadStructureTurnItem } from "./models.ts";

export const WORKSPACE_PREPARATION_INPUT = "Preparing workspace";

export function turnItemIsWorkspacePreparation(item: OrchestrationV2TurnItem): boolean {
  return (
    (item.type === "command_execution" && item.input === WORKSPACE_PREPARATION_INPUT) ||
    (item.status === "cancelled" &&
      (item.type === "run_interrupt_request" ||
        item.type === "run_interrupt_result" ||
        (item.type === "error" &&
          item.failure.code === ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE)))
  );
}

/** A reply the provider withdrew after a retry replaced it; it has nothing to show. */
export function turnItemIsWithdrawnReply(item: OrchestrationV2TurnItem): boolean {
  return (
    item.type === "assistant_message" &&
    item.status === "cancelled" &&
    item.text.length === 0 &&
    !item.attachments?.length
  );
}

export function workspacePreparationRetryRunIds(
  runs: ReadonlyArray<
    Pick<OrchestrationV2Run, "id" | "status" | "startedAt" | "workspacePreparation">
  >,
  items: ReadonlyArray<ThreadStructureTurnItem>,
): ReadonlySet<OrchestrationV2Run["id"]> {
  const stoppedRuns = new Map<OrchestrationV2Run["id"], "failed" | "interrupted">();
  for (const run of runs) {
    if (run.workspacePreparation === undefined) continue;
    if (
      run.status === "failed" ||
      (run.status === "interrupted" &&
        run.startedAt === null &&
        run.workspacePreparation.type === "worktree")
    ) {
      stoppedRuns.set(run.id, run.status);
    }
  }
  const retryable = new Set<OrchestrationV2Run["id"]>();
  if (stoppedRuns.size === 0) return retryable;
  for (const item of items) {
    if (item.runId === null) continue;
    const runStatus = stoppedRuns.get(item.runId);
    if (
      (runStatus === "failed" &&
        item.type === "error" &&
        item.status === "failed" &&
        item.failure.code === ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE) ||
      (runStatus === "interrupted" &&
        item.type === "command_execution" &&
        item.input === WORKSPACE_PREPARATION_INPUT &&
        item.status === "interrupted")
    ) {
      retryable.add(item.runId);
    }
  }
  return retryable;
}

// The texts of versions before beta 4, which stay in saved chats.
const OLD_RESTART_NOTICE =
  /^Cancelled because the server (?:restarted|shut down) before the provider work completed\.$/u;
const OLD_RESTART_CONTINUED_SUMMARY = "Fox restarted and resumed this turn";

const restartRows = new WeakMap<object, OrchestrationV2ProjectedTurnItem>();
const restartLists = new WeakMap<object, ReadonlyArray<OrchestrationV2ProjectedTurnItem>>();

function withCurrentRestartText<Row extends OrchestrationV2ProjectedTurnItem>(row: Row): Row {
  const { item } = row;
  const current =
    item.type === "system_notice" && OLD_RESTART_NOTICE.test(item.message)
      ? { ...item, message: RESTART_CUT_NOTICE, level: "info" as const }
      : item.type === "notification" && item.summary === OLD_RESTART_CONTINUED_SUMMARY
        ? { ...item, summary: RESTART_CONTINUED_SUMMARY }
        : null;
  if (current === null) return row;
  const known = restartRows.get(row);
  if (known !== undefined) return known as Row;
  const next = { ...row, item: current };
  restartRows.set(row, next);
  return next;
}

/**
 * One line for each restart. The line that says how the chat went on, or the offer to continue
 * under the last run, replaces the notice of the run that the restart ended.
 */
export function withOneLinePerRestart<Row extends OrchestrationV2ProjectedTurnItem>(
  rows: ReadonlyArray<Row>,
): ReadonlyArray<Row> {
  const known = restartLists.get(rows);
  if (known !== undefined) return known as ReadonlyArray<Row>;
  const shown: Row[] = [];
  let changed = false;
  for (const [index, row] of rows.entries()) {
    const next = withCurrentRestartText(row);
    if (next !== row) changed = true;
    if (next.item.type === "system_notice" && next.item.message === RESTART_CUT_NOTICE) {
      const { runId } = next.item;
      const after = rows
        .slice(index + 1)
        .find(
          ({ item }) =>
            item.runId !== runId && !(item.type === "user_message" && item.status === "pending"),
        );
      const wentOn =
        after?.item.type === "notification" &&
        [
          RESTART_CONTINUED_SUMMARY,
          OLD_RESTART_CONTINUED_SUMMARY,
          RESTART_STOPPED_WORK_SUMMARY,
          UPDATE_CONTINUED_SUMMARY,
        ].includes(after.item.summary);
      // Old notices are also on runs that offer nothing.
      if (wentOn || (after === undefined && next === row)) {
        changed = true;
        continue;
      }
    }
    shown.push(next);
  }
  const result = changed ? shown : rows;
  restartLists.set(rows, result);
  return result;
}

/** `refs/remotes/origin/main` as people read it: `origin/main`. */
export const shortRefName = (refName: string) => refName.replace(/^refs\/(?:heads|remotes)\//, "");
