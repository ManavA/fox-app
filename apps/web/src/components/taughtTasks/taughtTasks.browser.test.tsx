import { WS_METHODS } from "@t3tools/contracts/rpc";
import type {
  TaughtTasksAnswerInput,
  TaughtTasksRunInput,
  TaughtTasksSaveInput,
  TaughtTasksState,
} from "@t3tools/contracts/taughtTasks";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/components/ChatView";
import "~/index.css";
import {
  answerRpc,
  ENVIRONMENT_ID,
  type FakeDriver,
  installFakeEnvironment,
  threadWithHistory,
} from "../../../test/fakeEnvironment";
import { answerTaughtTasks, setTaughtTasks, taughtTasks } from "../../../test/fakeTaughtTasks";
import { openApp } from "../../../test/openApp";
import { findState, questionState, quietState, reportTask } from "./taskSamples.testkit";

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- The socket is the only fake layer.
vi.mock("../../../../../packages/client-runtime/src/connection/driver.ts", async (original) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    original<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

const button = (name: string | RegExp) => page.getByRole("button", { name, exact: true });
const step = (name: RegExp) => page.getByRole("button", { name });
const SKILL = {
  projectId: null,
  name: "monthly-report",
  description: "Monthly report",
  instructions: "Run it",
};

/** A server that keeps the state of a recording, a draft and a run. */
function fakeServer(start: TaughtTasksState) {
  const set = setTaughtTasks;
  set(start);
  const calls: Array<unknown> = [];
  const answers = [
    answerRpc(WS_METHODS.savedSkillsList, () => Effect.succeed([SKILL])),
    answerTaughtTasks(),
    answerRpc(WS_METHODS.taughtTasksRecord, (({ action }: { readonly action: string }) =>
      Effect.sync(() => {
        calls.push(action);
        if (action === "start") set({ recording: { paused: false, steps: 0, last: null } });
        if (action === "stop") set({ recording: null, draft: reportTask });
        if (action === "discard") set({ recording: null, draft: null });
        if (action === "pause" || action === "resume")
          set({ recording: { paused: action === "pause", steps: 1, last: null } });
      })) as never),
    answerRpc(WS_METHODS.taughtTasksSave, ((input: TaughtTasksSaveInput) =>
      Effect.sync(() => {
        calls.push(input);
        set({ draft: null });
        return { _tag: "Saved" };
      })) as never),
    answerRpc(WS_METHODS.taughtTasksRun, ((input: TaughtTasksRunInput) =>
      Effect.sync(() => {
        calls.push(input);
        const run = {
          id: "run1",
          name: "monthly-report",
          status: input.stepwise ? ("next" as const) : ("running" as const),
          words: 'Click "Export" in Ledger',
          done: 0,
        };
        set({ run, ...("draft" in input.task ? { draft: input.task.draft } : {}) });
        return run;
      })) as never),
    answerRpc(WS_METHODS.taughtTasksAnswer, ((input: TaughtTasksAnswerInput) =>
      Effect.sync(() => {
        calls.push(input);
        set({
          run: { ...taughtTasks().run!, status: input.answer === "stop" ? "stopped" : "done" },
        });
      })) as never),
  ];
  return {
    calls,
    set,
    [Symbol.dispose]: () => {
      for (const answer of answers) answer[Symbol.dispose]();
    },
  };
}

const chat = threadWithHistory("chat", 1);
const chatPath = `/${ENVIRONMENT_ID}/${chat.id}`;
const settings = "/settings/providers";

// oxlint-disable-next-line t3code/no-test-timeout-or-unreasoned-skip -- Passed in 18.1s in the isolated browser run.
it("teaches a task: record, change the steps, try them, save", { timeout: 30_000 }, async () => {
  using server = fakeServer(quietState);
  using _environment = installFakeEnvironment([chat], { taughtTasks: true });
  await using _app = await openApp(settings);
  await button("Teach a task").click();
  await expect.element(page.getByText("Fox is recording")).toBeVisible();
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  await button("Pause").click();
  await expect.element(page.getByText("Recording is paused")).toBeVisible();
  await button("Resume").click();
  await button("Stop").click();

  const name = page.getByLabelText("Name", { exact: true });
  await expect.element(name).toHaveFocus();
  await expect.element(name).toHaveValue("Export sales report");
  await expect.element(step(/^Write "\[File name\]"/u)).toBeVisible();
  await button('Move down: Click "Export" in Ledger').click();
  await button("Delete: Press ⌘S in Orders").click();
  await step(/^Write "\[File name\]"/u).click();
  await page.getByLabelText("Text", { exact: true }).fill("[File name] of [Month]");
  await userEvent.tab();
  await expect.element(step(/^Write "\[File name\] of \[Month\]"/u)).toBeVisible();
  await button("Undo").click();
  await expect.element(step(/^Write "\[File name\]" in/u)).toBeVisible();

  await button("Try it").click();
  await expect.element(page.getByText('Click "Export" in Ledger')).toBeVisible();
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  await button("Do this step").click();
  await expect.element(page.getByText("Finished", { exact: true })).toBeVisible();
  await button("Close").click();

  await name.fill("");
  await button("Save").click();
  await expect.element(page.getByRole("alert").getByText("Give it a name.")).toBeVisible();
  await name.fill("Weekly Report");
  await button("Save").click();
  await expect.element(page.getByText("Task saved").first()).toBeVisible();
  expect(server.calls.slice(0, 4)).toEqual(["start", "pause", "resume", "stop"]);
  const [tried, answered, saved] = server.calls.slice(4) as [
    TaughtTasksRunInput,
    unknown,
    TaughtTasksSaveInput,
  ];
  expect(tried.stepwise).toBe(true);
  expect(answered).toEqual({ run: "run1", answer: "continue" });
  expect(saved).toMatchObject({
    name: "weekly-report",
    description: "Weekly Report",
    replaces: null,
  });
  expect(saved.task.items.map(({ id }) => id)).toEqual(["s2", "s1", "s3", "l1", "s6"]);
  await expect.element(page.getByText("New task")).not.toBeInTheDocument();
});

it("runs a saved task with other values", async () => {
  using server = fakeServer(quietState);
  using _environment = installFakeEnvironment([chat], { taughtTasks: true });
  await using _app = await openApp(settings);
  await button("Run monthly-report").click();
  await expect
    .element(page.getByLabelText("Month", { exact: true }))
    .toHaveAttribute("placeholder", "From today's date");
  await page.getByLabelText("File name", { exact: true }).fill("Costs");
  await button("Run").click();
  await expect
    .element(page.getByRole("status").getByText('Click "Export" in Ledger'))
    .toBeVisible();
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  server.set({
    run: { id: "run1", name: "monthly-report", status: "failed", done: 1, message: "It is gone." },
  });
  await expect.element(page.getByText("It is gone.")).toBeVisible();
  await button("Close").first().click();
  await expect.element(page.getByText("It is gone.")).not.toBeInTheDocument();
  expect(server.calls).toEqual([
    {
      task: { projectId: null, name: "monthly-report" },
      values: [{ field: "name", value: "Costs" }],
      stepwise: false,
    },
  ]);
});

it("shows the question of an agent's run anywhere, also on a phone", async () => {
  await page.viewport(390, 844);
  using server = fakeServer({ ...quietState, canRecord: false });
  using _environment = installFakeEnvironment([chat], { taughtTasks: true });
  await using _app = await openApp(chatPath);
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  server.set(questionState);
  await button("Continue").click();
  await expect.element(page.getByText("Finished", { exact: true })).toBeVisible();
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  await button("Close").click();
  server.set({ run: { ...findState.run!, id: "run2" } });
  await expect.element(button("Use this")).toBeDisabled();
  await page.getByRole("radio", { name: /^Send now/u }).click();
  await button("Use this").click();
  await vi.waitFor(() =>
    expect(server.calls).toEqual([
      { run: "run1", answer: "continue" },
      { run: "run2", answer: { use: "7" } },
    ]),
  );
});

it("offers teaching only where it can record", async () => {
  using _server = fakeServer({ ...quietState, canRecord: false });
  using _environment = installFakeEnvironment([chat], { taughtTasks: true });
  await using _app = await openApp(settings);
  await expect.element(button("Run monthly-report")).toBeVisible();
  await expect.element(button("Teach a task")).not.toBeInTheDocument();
});
