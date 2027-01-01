import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  EventId,
  NodeId,
  ProjectId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { DEFAULT_GOAL_LIMITS, type Goal } from "@t3tools/contracts/goal";
import { ORCHESTRATION_V2_WS_METHODS } from "@t3tools/contracts/orchestrationV2";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

// Loaded here so that the first transform of the lazy route stays out of the test's time.
import "~/components/ChatView";
import "./GoalPanel";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import {
  ENVIRONMENT_ID,
  PROJECT_ID,
  answerRpc,
  installFakeEnvironment,
  publishLaunchedThread,
  pushThreadEvent,
  threadWithHistory,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { openApp } from "../../../test/openApp";

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- The socket is the only fake layer.
vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

it("a goal typed in a new chat starts once that chat exists", async () => {
  using _environment = installFakeEnvironment([], {
    acceptCommands: true,
    goals: true,
    settings: { defaultThreadEnvMode: "local" },
  });
  const thread = threadWithHistory("new-goal", 0);
  const calls: Array<unknown> = [];
  using _launch = answerRpc(ORCHESTRATION_V2_WS_METHODS.launchThread, () =>
    Effect.sync(() => {
      calls.push("chat");
      return publishLaunchedThread(thread);
    }),
  );
  using _propose = answerRpc(WS_METHODS.goalPropose, () =>
    Effect.succeed({ checks: [{ check: { type: "command", command: "npm test" }, kind: "test" }] }),
  );
  using _start = answerRpc(WS_METHODS.goalStart, (input) =>
    Effect.suspend(() => {
      calls.push(input);
      return Effect.never;
    }),
  );
  const draftId = DraftId.make("draft-goal");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId: thread.id,
      envMode: "local",
      workspaceExplicit: true,
    });
  await using _app = await openApp(`/draft/${draftId}`);
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();
  await page.getByTestId("composer-editor").click();
  await cdp().send("Input.insertText", { text: "/goal The harbour list loads" });
  await userEvent.keyboard("{Enter}");
  await expect
    .element(page.getByRole("textbox", { name: "Command of check 1" }))
    .toHaveValue("npm test");
  await expect.element(page.getByRole("button", { name: "Start", exact: true })).toBeEnabled();
  await userEvent.keyboard("{Control>}{Enter}{/Control}");
  await vi.waitFor(() =>
    expect(calls).toEqual([
      "chat",
      expect.objectContaining({
        threadId: thread.id,
        text: "The harbour list loads",
        checks: [{ type: "command", command: "npm test" }],
      }),
    ]),
  );
});

const answerProposal = () =>
  answerRpc(WS_METHODS.goalPropose, () =>
    Effect.succeed({ checks: [{ check: { type: "command", command: "npm test" }, kind: "test" }] }),
  );
const check = page.getByRole("textbox", { name: "Command of check 1" });
const typeMessage = async (text: string) => {
  await page.getByTestId("composer-editor").click();
  await cdp().send("Input.insertText", { text });
  await userEvent.keyboard("{Enter}");
};

it("keeps the goal and its checks when the message is not sent", async () => {
  using _environment = installFakeEnvironment([], {
    acceptCommands: true,
    goals: true,
    settings: { defaultThreadEnvMode: "local" },
  });
  const thread = threadWithHistory("refused-goal", 0);
  const launched = vi.fn();
  using _launch = answerRpc(ORCHESTRATION_V2_WS_METHODS.launchThread, () =>
    Effect.suspend(() => {
      launched();
      return Effect.die("The folder is gone");
    }),
  );
  using _propose = answerProposal();
  const draftId = DraftId.make("draft-refused-goal");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId: thread.id,
      envMode: "local",
      workspaceExplicit: true,
    });
  await using _app = await openApp(`/draft/${draftId}`);
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();
  await typeMessage("/goal The harbour list loads");
  await check.fill("npm test harbour");
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await vi.waitFor(() => expect(launched).toHaveBeenCalled());
  await expect
    .element(page.getByRole("textbox", { name: "Goal", exact: true }))
    .toHaveValue("The harbour list loads");
  await expect.element(check).toHaveValue("npm test harbour");
});

it("keeps the goal and its checks while the agent asks a question", async () => {
  const thread = threadWithHistory("asked-goal", 1);
  const at = thread.runs[0]!.requestedAt;
  using _environment = installFakeEnvironment([thread], { acceptCommands: true, goals: true });
  using _propose = answerProposal();
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  await typeMessage("/goal The harbour list loads");
  await check.fill("npm test harbour");
  const requestId = RuntimeRequestId.make("asked-goal-request");
  const event = { threadId: thread.id, occurredAt: at };
  pushThreadEvent({
    ...event,
    id: EventId.make("asked-goal-item"),
    type: "turn-item.updated",
    payload: {
      ...thread.items[0]!,
      id: TurnItemId.make("asked-goal-question"),
      ordinal: 9,
      type: "user_input_request",
      requestId,
      questions: [
        {
          id: "name",
          header: "name",
          question: "Which name?",
          options: [{ label: "Default", description: "Keep it" }],
          multiSelect: false,
        },
      ],
    } as never,
  });
  pushThreadEvent({
    ...event,
    id: EventId.make("asked-goal-request-event"),
    type: "runtime-request.updated",
    payload: {
      id: requestId,
      nodeId: NodeId.make("asked-goal-node"),
      providerTurnId: null,
      nativeRequestRef: null,
      kind: "user_input",
      status: "pending",
      responseCapability: { type: "message" },
      createdAt: at,
      resolvedAt: null,
    } as never,
  });
  await expect.element(page.getByText("Which name?").first()).toBeVisible();
  await expect.element(check).toHaveValue("npm test harbour");
  await expect
    .element(page.getByRole("textbox", { name: "Goal", exact: true }))
    .toHaveValue("The harbour list loads");
  await expect.element(page.getByRole("button", { name: "Start", exact: true })).toBeDisabled();
});

it("says that a goal is open when another one is typed", async () => {
  const thread = threadWithHistory("second-goal", 1);
  const at = "2026-12-30T10:00:00.000Z";
  const goal: Goal = {
    goalId: "goal",
    threadId: ThreadId.make(thread.id),
    projectId: ProjectId.make(PROJECT_ID),
    text: "The harbour list loads",
    checks: [{ type: "command", command: "npm test" }],
    limits: DEFAULT_GOAL_LIMITS,
    otherAgent: false,
    status: "working",
    stopReason: null,
    missing: [],
    needsYou: false,
    held: false,
    turns: 1,
    tokens: 1_000,
    workedMs: 1_000,
    workingSince: null,
    results: [],
    changedSince: false,
    review: null,
    editedTests: [],
    createdAt: at,
    updatedAt: at,
    endedAt: null,
  };
  using _environment = installFakeEnvironment([thread], { acceptCommands: true, goals: true });
  using _goals = answerRpc(WS_METHODS.goalSubscribe, () =>
    Stream.concat(Stream.make({ goals: [goal], turns: [] }), Stream.never),
  );
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText("The harbour list loads").first()).toBeVisible();
  await typeMessage("/goal The map loads");
  await expect.element(page.getByText("This chat already has a goal")).toBeVisible();
  await expect
    .element(page.getByTestId("composer-editor"))
    .toHaveTextContent("/goal The map loads");
});
