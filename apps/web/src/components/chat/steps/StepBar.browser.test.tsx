import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { TurnItemId } from "@t3tools/contracts/baseSchemas";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/components/ChatView";
import "~/index.css";
import { useRightPanelStore } from "~/rightPanelStore";
import {
  ENVIRONMENT_ID,
  type FakeDriver,
  type FakeThread,
  installFakeEnvironment,
  threadWithHistory,
} from "../../../../test/fakeEnvironment";
import { answerRunSteps, fakeStepList } from "../../../../test/fakeRunSteps";
import { openApp } from "../../../../test/openApp";
import { closeSteps } from "./stepsStore";

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- The socket is the only fake layer.
vi.mock("../../../../../../packages/client-runtime/src/connection/driver.ts", async (original) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    original<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

const base = threadWithHistory("steps", 1);
const run = base.runs[0]!;
const at = run.requestedAt;
const chat: FakeThread = {
  ...base,
  items: [
    base.items[0]!,
    ...Array.from({ length: 24 }, (_, index) => ({
      id: TurnItemId.make(`work-${index + 1}`),
      threadId: base.id,
      runId: run.id,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: index + 1,
      status: "completed" as const,
      title: null,
      startedAt: at,
      completedAt: at,
      updatedAt: at,
      type: "command_execution" as const,
      input: `trail-map build --part ${index + 1}`,
      output: "done",
      exitCode: 0,
    })),
    { ...base.items[1]!, ordinal: 25 },
  ],
};
const list = fakeStepList(chat.id, run.id, (number) => `work-${number}`);
const path = `/${ENVIRONMENT_ID}/${chat.id}`;
const slider = () => page.getByRole("slider", { name: "Step" });

const expectShown = (text: string) =>
  vi.waitFor(() => {
    const shown = document.querySelector<HTMLElement>("[data-step-shown]");
    expect(shown?.textContent).toContain(text);
    const box = shown!.getBoundingClientRect();
    expect(box.top).toBeGreaterThan(0);
    expect(box.bottom).toBeLessThan(700);
  });

const closeAll = () => {
  closeSteps();
  useRightPanelStore.getState().close(scopeThreadRef(ENVIRONMENT_ID, chat.id));
};

const openBar = async () => {
  await expect.element(page.getByText("Answer 0 for steps.")).toBeVisible();
  const button = page.getByRole("button", { name: "Go through the steps" }).first();
  await expect.element(button).toBeInTheDocument();
  (button.element() as HTMLElement).click();
  await expect.element(slider()).toBeVisible();
};

it("shows no bar until it is asked for, and none on a server without steps", async () => {
  await page.viewport(1280, 900);
  using _answers = answerRunSteps(list);
  using _closed = { [Symbol.dispose]: closeAll };
  using _environment = installFakeEnvironment([chat]);
  await using _app = await openApp(path);
  await expect.element(page.getByText("Answer 0 for steps.")).toBeVisible();
  expect(document.querySelector("[data-step-bar]")).toBeNull();
  expect(page.getByRole("button", { name: "Go through the steps" }).elements()).toHaveLength(0);
});

it("goes through the steps by key, and the chat follows", async () => {
  await page.viewport(1280, 900);
  using _answers = answerRunSteps(list);
  using _closed = { [Symbol.dispose]: closeAll };
  using _environment = installFakeEnvironment([chat], { runSteps: true });
  await using _app = await openApp(path);
  await openBar();
  await expect.element(page.getByText("Step 24 of 24")).toBeVisible();
  expect(document.querySelectorAll('[data-step-mark="failed"]')).toHaveLength(1);
  expect(document.querySelectorAll('[data-step-mark="permanent"]')).toHaveLength(1);

  (slider().element() as HTMLElement).focus();
  await userEvent.keyboard("{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}");
  await expect.element(page.getByText("pushed, cannot be taken back")).toBeVisible();
  await userEvent.keyboard("{ArrowLeft}{ArrowLeft}{ArrowLeft}");
  await expect.element(page.getByText("failed, exit code 1")).toBeVisible();
  await expectShown("--part 17");
  await userEvent.keyboard("{Home}");
  await expect.element(page.getByText("Step 1 of 24")).toBeVisible();

  await page.getByRole("button", { name: "Speed: 4 times" }).click();
  await page.getByRole("button", { name: "Play" }).click();
  await expect.element(page.getByText("Step 24 of 24"), { timeout: 10_000 }).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Play" })).toBeVisible();
  (slider().element() as HTMLElement).focus();
  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(document.querySelector("[data-step-bar]")).toBeNull());
});

it("shows the changes of the step and the whole file as it was", async () => {
  await page.viewport(1280, 900);
  using answers = answerRunSteps(list);
  using _closed = { [Symbol.dispose]: closeAll };
  using _environment = installFakeEnvironment([chat], { runSteps: true });
  await using _app = await openApp(path);
  await openBar();
  await page.getByRole("button", { name: "Changes at this step" }).click();
  await expect.element(page.getByRole("button", { name: "Since the turn began" })).toBeVisible();
  await vi.waitFor(() => expect(answers.asked.diffs.at(-1)?.itemId).toBe("work-24"));
  (slider().element() as HTMLElement).focus();
  await userEvent.keyboard("{ArrowLeft}");
  await vi.waitFor(() => expect(answers.asked.diffs.at(-1)?.itemId).toBe("work-23"));
  await expectShown("--part 23");
  await page.getByRole("button", { name: "Previous" }).click();
  await vi.waitFor(() => expect(answers.asked.diffs.at(-1)?.itemId).toBe("work-22"));
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await expectShown("--part 23");
  await page.getByRole("button", { name: "Since the turn began" }).click();
  await vi.waitFor(() => expect(answers.asked.diffs.at(-1)?.since).toBe("run"));
  await page.getByRole("button", { name: "Whole file at this step" }).click();
  await expect.element(page.getByRole("button", { name: "Back to changes" })).toBeVisible();
});

it("starts again from a step with the person's words, and names what stays", async () => {
  await page.viewport(390, 800);
  using answers = answerRunSteps(list);
  using _closed = { [Symbol.dispose]: closeAll };
  using _environment = installFakeEnvironment([chat], { runSteps: true });
  await using _app = await openApp(path);
  await openBar();
  (slider().element() as HTMLElement).focus();
  await userEvent.keyboard("{Home}");
  await page.getByRole("button", { name: "Start again from here" }).click();
  await expect.element(page.getByText("Start again from step 1")).toBeVisible();
  await expect.element(page.getByText(/^Not taken back: 20 /)).toBeVisible();
  const start = page.getByRole("button", { name: "Start", exact: true });
  await expect.element(start).toBeDisabled();
  await page.getByRole("textbox", { name: "What to do differently" }).fill("Use metres");
  await start.click();
  await vi.waitFor(() => expect(answers.asked.branches).toHaveLength(1));
  expect(answers.asked.branches[0]).toMatchObject({ itemId: "work-1", instructions: "Use metres" });
});

it("runs a command to find the first bad step and goes there", async () => {
  await page.viewport(1280, 900);
  using answers = answerRunSteps(list, {
    badStep: 17,
    goodStep: 16,
    checks: [
      { step: 24, result: "failed", exitCode: 1, durationMs: 400, output: "1 marker moved" },
      { step: 0, result: "passed", exitCode: 0, durationMs: 380, output: "" },
    ],
  });
  using _closed = { [Symbol.dispose]: closeAll };
  using _environment = installFakeEnvironment([chat], { runSteps: true });
  await using _app = await openApp(path);
  await openBar();
  await page.getByRole("button", { name: "Find the step that broke it" }).click();
  await expect.element(page.getByText(/^First fails at Step 17/)).toBeVisible();
  await page.getByRole("button", { name: "Find", exact: true }).click();
  await vi.waitFor(() => expect(answers.asked.searches[0]?.command).toBe("trail-map check"));
  await page.getByRole("button", { name: "Go to step 17" }).click();
  await expect.element(page.getByText("Step 17 of 24")).toBeVisible();
});
