import { RunId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import {
  ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { withOneLinePerRestart, workspacePreparationRetryRunIds } from "./turnItemPresentation.ts";

function command(input: string): OrchestrationV2TurnItem {
  const now = DateTime.makeUnsafe("2026-08-03T00:00:00.000Z");
  return {
    id: TurnItemId.make("item-command"),
    threadId: ThreadId.make("thread-1"),
    runId: RunId.make("run-1"),
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: "completed",
    title: "Workspace ready",
    startedAt: now,
    completedAt: now,
    updatedAt: now,
    type: "command_execution",
    input,
    output: "Workspace preparation completed.",
    exitCode: 0,
  };
}

function preparationFailure(
  status: OrchestrationV2TurnItem["status"],
  code: string | null = ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE,
): OrchestrationV2TurnItem {
  const {
    input: _input,
    output: _output,
    exitCode: _exitCode,
    ...base
  } = command("") as Extract<OrchestrationV2TurnItem, { type: "command_execution" }>;
  return {
    ...base,
    id: TurnItemId.make("item-error"),
    status,
    title: "Workspace preparation failed",
    type: "error",
    failure: { class: "validation_error", message: "fetch failed", code, retryable: false },
  };
}

describe("withOneLinePerRestart", () => {
  const row = (runId: string, fields: Record<string, unknown>) => {
    const {
      input: _input,
      output: _output,
      exitCode: _exitCode,
      ...base
    } = command("") as Extract<OrchestrationV2TurnItem, { type: "command_execution" }>;
    const id = TurnItemId.make(`item-${runId}-${String(fields.type)}`);
    return {
      position: 0,
      visibility: "local" as const,
      sourceThreadId: base.threadId,
      sourceItemId: id,
      item: { ...base, id, runId: RunId.make(runId), ...fields } as OrchestrationV2TurnItem,
    };
  };
  const notice = (message: string) => row("run-1", { type: "system_notice", message });
  const went = (summary: string) =>
    row("run-2", { type: "notification", source: { kind: "system" }, outcome: "updated", summary });
  const next = row("run-2", { type: "user_message", text: "Go on" });
  const lines = (...rows: ReturnType<typeof row>[]) =>
    withOneLinePerRestart(rows).map(({ item }) =>
      item.type === "system_notice"
        ? item.message
        : item.type === "notification"
          ? item.summary
          : item.type,
    );
  const old = "Cancelled because the server restarted before the provider work completed.";
  const oldQuit = "Cancelled because the server shut down before the provider work completed.";
  const cut = "Fox restarted while this was running.";

  it("keeps only the line that says the chat went on", () => {
    const continued = "Fox restarted and continued.";
    expect(lines(notice(old), went("Fox restarted and resumed this turn"))).toEqual([continued]);
    expect(lines(notice(oldQuit), went(continued))).toEqual([continued]);
    expect(lines(notice(cut), went(continued))).toEqual([continued]);
    const updated = "Fox had to update. The chat goes on.";
    expect(lines(notice(cut), went(updated))).toEqual([updated]);
  });

  it("leaves the last cut run to the offer below it and says it plainly afterwards", () => {
    expect(lines(notice(cut))).toEqual([]);
    expect(lines(notice(cut), next)).toEqual([cut, "user_message"]);
    expect(lines(notice(old))).toEqual([cut]);
    expect(withOneLinePerRestart([notice(old)])[0]?.item).toMatchObject({ level: "info" });
  });
});

const worktree = { type: "worktree", baseRef: "main" } as const;
function run(
  status: OrchestrationV2Run["status"],
  workspacePreparation?: typeof worktree,
): Pick<OrchestrationV2Run, "id" | "status" | "startedAt" | "workspacePreparation"> {
  return {
    id: RunId.make("run-1"),
    status,
    startedAt: null,
    ...(workspacePreparation === undefined ? {} : { workspacePreparation }),
  };
}

describe("workspacePreparationRetryRunIds", () => {
  it("offers a retry while the run still ends in its failed preparation", () => {
    const failure = [preparationFailure("failed")];
    expect([...workspacePreparationRetryRunIds([run("failed", worktree)], failure)]).toEqual([
      RunId.make("run-1"),
    ]);
    expect(workspacePreparationRetryRunIds([run("preparing", worktree)], failure).size).toBe(0);
    expect(workspacePreparationRetryRunIds([run("failed")], failure).size).toBe(0);
    expect(
      workspacePreparationRetryRunIds(
        [run("failed", worktree)],
        [preparationFailure("failed", "provider_crashed")],
      ).size,
    ).toBe(0);
  });
});
