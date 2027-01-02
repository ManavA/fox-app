import { RunId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { deriveTimelineEntriesFromVisibleTurnItems } from "./session-logic";
import {
  deriveMessagesTimelineRows,
  workEntryDisplayLabel,
} from "./components/chat/MessagesTimeline.logic";

const retainedMessage =
  "2026-03-14T16:11:12.550224Z ERROR codex_core::codex: failed to load skill /home/sebherrerabe/repos/devsuite/.agent/skills/monorepo-scaffolding/SKILL.md: invalid YAML: mapping va...";
const now = DateTime.makeUnsafe("2026-09-05T00:00:00.000Z");
const baseItem = {
  id: TurnItemId.make("diagnostic"),
  threadId: ThreadId.make("thread-1"),
  runId: RunId.make("run-1"),
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 0,
  status: "completed" as const,
  title: "Runtime error",
  startedAt: now,
  completedAt: now,
  updatedAt: now,
};

function workEntry(item: OrchestrationV2TurnItem) {
  const [entry] = deriveTimelineEntriesFromVisibleTurnItems({
    visibleTurnItems: [
      {
        position: 0,
        visibility: "local",
        sourceThreadId: item.threadId,
        sourceItemId: item.id,
        item,
      },
    ],
    optimisticMessages: [],
  });
  if (entry?.kind !== "work") throw new Error("Expected a work-log entry");
  return entry.entry;
}

function errorItem(
  overrides: Partial<Extract<OrchestrationV2TurnItem, { type: "error" }>> = {},
): Extract<OrchestrationV2TurnItem, { type: "error" }> {
  return {
    ...baseItem,
    type: "error",
    failure: {
      class: "provider_error",
      message: retainedMessage,
      code: "runtime_error",
      retryable: false,
    },
    ...overrides,
  };
}

describe("runtime diagnostics in the v2 work log", () => {
  it("shows the retained error message in place of a generic row label", () => {
    const entry = workEntry(errorItem());

    expect(entry).toMatchObject({ label: "Runtime error", detail: retainedMessage });
    expect(workEntryDisplayLabel(entry, undefined)).toBe(retainedMessage);
  });

  it("keeps retry progress visible while retaining its diagnostic detail", () => {
    const entry = workEntry(
      errorItem({
        title: "Provider retry",
        status: "running",
        retry: { attempt: 2, maxAttempts: 5, retryDelayMs: 1_500 },
      }),
    );

    expect(workEntryDisplayLabel(entry, undefined)).toBe(
      "The model did not answer. Trying again after 2s (2 of 5)",
    );
    expect(entry.detail).toBe(retainedMessage);
  });

  it.each([
    ["transport_error", "connection", "No connection to the model. Trying again (1 of 5)"],
    ["provider_error", "api_error_529", "The model is busy. Trying again (1 of 5)"],
    ["usage_limit", "api_error_429", "Too many requests. Trying again (1 of 5)"],
  ] as const)("says why a %s %s is tried again", (reason, code, label) => {
    const entry = workEntry(
      errorItem({
        status: "running",
        failure: { class: reason, message: retainedMessage, code, retryable: true },
        retry: { attempt: 1, maxAttempts: 5, retryDelayMs: null },
      }),
    );
    expect(workEntryDisplayLabel(entry, undefined)).toBe(label);
  });

  it("keeps a diagnostic separate from adjacent tool summaries", () => {
    const entries = deriveTimelineEntriesFromVisibleTurnItems({
      visibleTurnItems: [
        {
          ...baseItem,
          type: "command_execution" as const,
          id: TurnItemId.make("command-before"),
          input: "git status",
          output: "clean",
          exitCode: 0,
        },
        errorItem(),
        {
          ...baseItem,
          type: "command_execution" as const,
          id: TurnItemId.make("command-after"),
          input: "git diff",
          output: "",
          exitCode: 0,
        },
      ].map((item, position) => ({
        position,
        visibility: "local" as const,
        sourceThreadId: item.threadId,
        sourceItemId: item.id,
        item,
      })),
      optimisticMessages: [],
    });
    const rows = deriveMessagesTimelineRows({
      timelineEntries: entries,
      isWorking: true,
      activeTurnStartedAt: DateTime.formatIso(now),
      latestRun: {
        runId: baseItem.runId,
        status: "running",
        startedAt: DateTime.formatIso(now),
        completedAt: null,
      },
      turnDiffSummaries: [],
      supportsConversationRollback: false,
    });
    const diagnostic = rows.find((row) => row.id === baseItem.id);

    expect(diagnostic?.kind).toBe("work");
    if (diagnostic?.kind !== "work") throw new Error("Expected a diagnostic row");
    expect(diagnostic.isExpandedToolGroup).toBe(false);
    expect(diagnostic.groupedEntries).toHaveLength(1);
    expect(workEntryDisplayLabel(diagnostic.groupedEntries[0]!, undefined)).toBe(retainedMessage);
  });
});
