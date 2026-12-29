import { NodeId, RuntimeRequestId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";

import { answersProblem, requestContentHash } from "./requestContent.ts";

const now = DateTime.makeUnsafe(0);
const thread = { id: ThreadId.make("thread"), worktreePath: "/repo" };
const request = { id: RuntimeRequestId.make("request"), kind: "command" as const };
const item: Extract<OrchestrationV2TurnItem, { type: "approval_request" }> = {
  id: TurnItemId.make("item"),
  threadId: thread.id,
  runId: null,
  nodeId: NodeId.make("node"),
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 1,
  status: "waiting",
  title: null,
  startedAt: now,
  completedAt: null,
  updatedAt: now,
  type: "approval_request",
  requestId: request.id,
  requestKind: "command",
  command: { text: "ls", cwd: "/repo" },
};
const hash = requestContentHash(thread, request, [item]);

it("names all that a person sees of a request, and nothing else", () => {
  expect(hash).toMatch(/^[a-f0-9]{64}$/);
  const later = { ...item, updatedAt: DateTime.makeUnsafe(5), ordinal: 9, reason: undefined };
  const reordered = { ...later, command: { cwd: "/repo", text: "ls" } };
  expect(requestContentHash(thread, request, [reordered])).toBe(hash);
});

it.each([
  ["command", { command: { text: "ls -a", cwd: "/repo" } }],
  ["folder", { command: { text: "ls", cwd: "/" } }],
  ["reason", { reason: "Needs network" }],
  ["app name", { appName: "Other" }],
  ["answers offered", { options: [{ decision: "accept" as const, label: "Yes" }] }],
])("another %s is another request", (_name, change) => {
  expect(requestContentHash(thread, request, [{ ...item, ...change }])).not.toBe(hash);
});

it("another chat, folder of the chat or id is another request", () => {
  const other = RuntimeRequestId.make("other");
  expect(requestContentHash({ ...thread, worktreePath: "/x" }, request, [item])).not.toBe(hash);
  expect(requestContentHash({ ...thread, id: ThreadId.make("other") }, request, [item])).not.toBe(
    hash,
  );
  expect(
    requestContentHash(thread, { ...request, id: other }, [{ ...item, requestId: other }]),
  ).not.toBe(hash);
});

it("has no name for a request that shows nothing", () => {
  expect(requestContentHash(thread, request, [])).toBeNull();
  expect(requestContentHash(thread, { ...request, kind: "user_input" }, [item])).toBeNull();
});

const color = {
  id: "color",
  header: "Color",
  question: "Which?",
  options: [
    { label: "Red", description: "Warm" },
    { label: "Blue", description: "Cold", value: "b" },
  ],
};
const several = { ...color, multiSelect: true };

it.each([
  [color, { color: "Red" }, null],
  [color, { color: "my own" }, null],
  [color, {}, "unanswered"],
  [color, { color: "  " }, "unanswered"],
  [color, { color: ["Red"] }, "not_fitting"],
  [color, { color: "Red", other: "x" }, "not_fitting"],
  [color, { toString: "x" }, "not_fitting"],
  [{ ...color, required: false }, {}, null],
  [{ ...color, allowCustomAnswer: false }, { color: "b" }, null],
  [{ ...color, allowCustomAnswer: false }, { color: "Blue" }, "not_fitting"],
  [several, { color: ["Red", "b"] }, null],
  [several, { color: [] }, null],
  [several, { color: "my own" }, null],
  [several, { color: ["Red", "Red"] }, "not_fitting"],
  [several, { color: ["Green"] }, "not_fitting"],
  [{ ...several, minSelections: 2 }, { color: ["Red"] }, "unanswered"],
  [{ ...several, required: true }, { color: [] }, "unanswered"],
  [{ ...several, required: true, minSelections: 1 }, { color: "my own" }, "not_fitting"],
] as const)("%# judges answers to %o", (question, answers, problem) => {
  expect(answersProblem([question], answers)).toBe(problem);
});
