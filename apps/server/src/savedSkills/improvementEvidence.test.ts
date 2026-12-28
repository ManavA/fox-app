import { expect, it } from "@effect/vitest";
import { MessageId, RunId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";

import { noticeFinishedWork } from "./improvementEvidence.ts";

it("records facts from finished local work without copying messages or command arguments", () => {
  const id = RunId.make("run");
  const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "model" };
  const run = {
    id,
    status: "completed" as const,
    modelSelection,
    completedAt: DateTime.makeUnsafe(300_000),
  };
  const base = (id: string) => ({
    id: TurnItemId.make(id),
    threadId: ThreadId.make("thread"),
    runId: run.id,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: "completed" as const,
    title: null,
    startedAt: DateTime.makeUnsafe(1_000),
    completedAt: run.completedAt,
    updatedAt: run.completedAt,
  });
  const command = (id: string, exitCode: number, completedAt: number) => ({
    ...base(id),
    type: "command_execution" as const,
    input: "npm test -- private-file",
    completedAt: DateTime.makeUnsafe(completedAt),
    exitCode,
  });
  const items: ReadonlyArray<OrchestrationV2TurnItem> = [
    command("a", 1, 201_000),
    command("b", 0, 210_000),
    { ...command("outside", 1, 500_000), cwd: "external" },
    { ...command("skipped", 1, 200_000), toolNonExecutionKind: "rejected" },
    ...["steer-1", "steer-2"].map((id) => ({
      ...base(id),
      type: "user_message" as const,
      createdBy: "user" as const,
      creationSource: "web" as const,
      messageId: MessageId.make(id),
      inputIntent: "steer" as const,
      text: "private message",
      attachments: [],
    })),
  ];
  const observation = noticeFinishedWork(run, items, true);
  expect(observation?.modelSelection).toEqual(modelSelection);
  expect(observation?.evidence.map(({ kind }) => kind).sort()).toEqual([
    "correction",
    "failed-check",
    "repeated-command",
    "slow-step",
    "slow-step",
    "undo",
  ]);
  expect(JSON.stringify(observation)).not.toContain("private");
  expect(noticeFinishedWork({ ...run, completedAt: null }, items, false)).toBeUndefined();
});
