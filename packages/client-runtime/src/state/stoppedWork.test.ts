import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Cause from "effect/Cause";
import { expect, it, vi } from "vite-plus/test";

import type { EnvironmentThreadShell } from "./models.ts";
import { bulkQuestion, continuableThreads, continueThreads, stopThreads } from "./stoppedWork.ts";

const environmentId = EnvironmentId.make("local");
const thread = (id: string, status: string, runId = `run-${id}`) =>
  ({
    environmentId,
    id: ThreadId.make(id),
    title: `Chat ${id}`,
    runtimeMode: "full-access",
    interactionMode: "default",
    runtime: { status, activeRunId: status === "running" ? RunId.make(runId) : null },
    latestRun: { runId: RunId.make(runId), status },
  }) as unknown as EnvironmentThreadShell;
const ok = AsyncResult.success({ sequence: 1 });
const bad = AsyncResult.failure(Cause.fail("offline"));

it("offers to continue only runs it stopped that are still the last of their chat", async () => {
  const running = [thread("a", "running"), thread("b", "running"), thread("c", "running")];
  const interrupt = vi.fn(async ({ input }: { readonly input: { readonly threadId: string } }) =>
    input.threadId === "c" ? bad : ok,
  );
  const { stopped, failed } = await stopThreads(running, interrupt, () => running);
  expect(failed.map(({ id }) => id)).toEqual(["c"]);
  expect(
    continuableThreads(stopped, [
      thread("a", "interrupted"),
      thread("b", "interrupted", "run-newer"),
      thread("c", "interrupted"),
      thread("old", "interrupted"),
    ]).map(({ id }) => id),
  ).toEqual(["a"]);
});

it("remembers the run that it stopped, not the one from before the question", async () => {
  let shells = [thread("a", "running", "first"), thread("b", "running", "first")];
  const asked = shells;
  shells = [thread("a", "running", "second"), thread("b", "running", "first")];
  const { stopped } = await stopThreads(
    asked,
    async ({ input }) => {
      // Its next message started while the stop was on its way.
      if (input.threadId === "b") shells = [shells[0]!, thread("b", "interrupted", "second")];
      return ok;
    },
    () => shells,
  );
  const now = [thread("a", "interrupted", "second"), thread("b", "interrupted", "second")];
  expect(continuableThreads(stopped, now).map(({ id }) => id)).toEqual(["a", "b"]);
});

it("continues the run before the waiting messages, and names a chat that could not", async () => {
  const calls: Array<string> = [];
  const { failed } = await continueThreads(
    [thread("a", "interrupted"), thread("b", "interrupted")],
    {
      newId: () => "message",
      startTurn: async ({ input }) => {
        calls.push(`start ${input.threadId} ${input.manualContinuationOfRunId}`);
        return input.threadId === "b" ? bad : ok;
      },
      resumeQueue: async ({ input }) => {
        calls.push(`queue ${input.threadId}`);
        return ok;
      },
    },
  );
  expect(calls).toEqual(["start a run-a", "start b run-b", "queue a"]);
  expect(failed.map(({ id }) => id)).toEqual(["b"]);
});

it("counts the chats in the question and names the first eight", () => {
  const ten = Array.from({ length: 10 }, (_, index) => ({ title: `Chat ${index}` }));
  const question = bulkQuestion("stop", ten);
  expect(question.title).toBe("Stop 10 chats?");
  expect(question.names).toHaveLength(9);
  expect(question.names.at(-1)).toBe("and 2 more");
  expect(bulkQuestion("continue", ten.slice(0, 1))).toEqual({
    title: 'Continue "Chat 0"?',
    names: [],
  });
});
