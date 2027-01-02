import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_GOAL_LIMITS, type Goal } from "@t3tools/contracts/goal";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { GoalLine } from "./GoalLine";
import { GoalPanel } from "./GoalPanel";

const goal = (fields: Partial<Goal> = {}): Goal => ({
  goalId: "goal",
  threadId: ThreadId.make("chat"),
  projectId: ProjectId.make("project"),
  text: "The harbour list loads",
  checks: [{ type: "command", command: "npm test" }],
  limits: DEFAULT_GOAL_LIMITS,
  otherAgent: false,
  status: "reached",
  stopReason: null,
  missing: [],
  needsYou: false,
  held: false,
  turns: 2,
  tokens: 41_000,
  workedMs: 65_000,
  workingSince: null,
  results: [
    {
      check: { type: "command", command: "npm test" },
      status: "passed",
      exitCode: 0,
      output: "4 passed",
      durationMs: 1_200,
    },
  ],
  changedSince: false,
  review: { verdict: "reached", text: "It loads.", agent: "codex sol", threadId: null },
  editedTests: [],
  createdAt: "2026-12-30T10:00:00.000Z",
  updatedAt: "2026-12-30T10:00:00.000Z",
  endedAt: "2026-12-30T10:05:00.000Z",
  ...fields,
});

const line = (shown: Goal, onAction = vi.fn()) => (
  <GoalLine
    environmentId={EnvironmentId.make("local")}
    goal={shown}
    turns={[]}
    canAct
    onAction={onAction}
    onEdit={vi.fn()}
    onOpenThread={vi.fn()}
  />
);

it("shows an old proof as changed and offers to check again", async () => {
  const onAction = vi.fn();
  await using screen = await render(line(goal({ changedSince: true }), onAction));
  await expect.element(screen.getByRole("status")).toHaveTextContent("Changed since");
  await expect.element(screen.getByText("Reached", { exact: true })).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Check again" }).click();
  expect(onAction).toHaveBeenCalledExactlyOnceWith("recheck");
  await screen.getByRole("button", { name: /The harbour list loads/ }).click();
  await expect.element(screen.getByText("Passed, changed since")).toBeVisible();
});

it("says what is missing and which tests the agent changed", async () => {
  await using screen = await render(
    line(
      goal({
        status: "stopped",
        stopReason: "no-progress",
        missing: ["npm test fails"],
        editedTests: ["src/list.test.ts"],
      }),
    ),
  );
  await screen.getByRole("button", { name: /The harbour list loads/ }).click();
  for (const text of ["No progress", "npm test fails", "Tests were changed", "src/list.test.ts"])
    await expect.element(screen.getByText(text, { exact: true })).toBeVisible();
});

it("names what is missing and how a test was made easier without opening it", async () => {
  await using screen = await render(
    line(
      goal({
        status: "working",
        endedAt: null,
        missing: ["npm run lint fails"],
        editedTests: ["evals/reply.yaml", "src/list.test.ts"],
        easierTests: [
          {
            file: "evals/reply.yaml",
            kind: "bar-lowered",
            line: "threshold: 0.9 → threshold: 0.7",
          },
        ],
      }),
    ),
  );
  await expect.element(screen.getByText("Still missing: npm run lint fails")).toBeVisible();
  await expect.element(screen.getByText("Test made easier: pass mark lowered")).toBeVisible();
  await expect.element(screen.getByText("threshold: 0.9 → threshold: 0.7")).toBeVisible();
  await screen.getByRole("button", { name: /The harbour list loads/ }).click();
  await expect.element(screen.getByText("src/list.test.ts", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("evals/reply.yaml", { exact: true })).toBeVisible();
});

it("pauses with one button", async () => {
  const onAction = vi.fn();
  await using screen = await render(
    line(goal({ status: "working", endedAt: null, results: [], review: null }), onAction),
  );
  await expect.element(screen.getByText("0 of 1 checks")).toBeVisible();
  await screen.getByRole("button", { name: "Pause goal" }).click();
  expect(onAction).toHaveBeenCalledExactlyOnceWith("pause");
});

it("says what paused the goal when it was not the person", async () => {
  await using screen = await render(line(goal({ status: "paused", pauseReason: "turn-stopped" })));
  await expect
    .element(screen.getByRole("status"))
    .toHaveTextContent("Paused · The turn was stopped");
  await screen.rerender(line(goal({ status: "working", pauseReason: "turn-stopped" })));
  await expect.element(screen.getByRole("status")).toHaveTextContent("Working");
});

it("says that a race goes on after a pause, with the way to it", async () => {
  const onOpenThread = vi.fn();
  const racer = ThreadId.make("racer");
  const shown = (status: Goal["status"]) => (
    <GoalLine
      environmentId={EnvironmentId.make("local")}
      goal={goal({ status, endedAt: null })}
      turns={[]}
      canAct
      racer={racer}
      onAction={vi.fn()}
      onEdit={vi.fn()}
      onOpenThread={onOpenThread}
    />
  );
  await using screen = await render(shown("working"));
  await expect.element(screen.getByText("A race is still running")).not.toBeInTheDocument();
  await screen.rerender(shown("paused"));
  await expect.element(screen.getByText("A race is still running")).toBeVisible();
  await screen.getByRole("button", { name: "Open chat" }).click();
  expect(onOpenThread).toHaveBeenCalledExactlyOnceWith(racer);
});

function Panel({ onSubmit }: { readonly onSubmit: Parameters<typeof GoalPanel>[0]["onSubmit"] }) {
  const [text, setText] = useState("The list loads");
  return (
    <GoalPanel
      text={text}
      onTextChange={setText}
      proposal={{
        checks: [
          { check: { type: "command", command: "npm test" }, kind: "test" },
          { check: { type: "command", command: "npm run lint" }, kind: "lint" },
        ],
        error: null,
        retry: vi.fn(),
      }}
      onClose={vi.fn()}
      onSubmit={onSubmit}
    />
  );
}

it("starts with the checks and limits the person chose", async () => {
  const onSubmit = vi.fn();
  await using screen = await render(<Panel onSubmit={onSubmit} />);
  await expect.element(screen.getByRole("textbox", { name: "Tokens" })).toHaveValue("5,000,000");
  await screen.getByRole("textbox", { name: "Command of check 1" }).fill("npm test -- list");
  await screen.getByRole("textbox", { name: "Turns" }).fill("");
  await screen.getByRole("textbox", { name: "Minutes" }).fill("0");
  await expect.element(screen.getByRole("button", { name: "Start" })).toBeDisabled();
  await screen.getByRole("textbox", { name: "Minutes" }).fill("30");
  await userEvent.keyboard("{Control>}{Enter}{/Control}");
  expect(onSubmit).toHaveBeenCalledExactlyOnceWith({
    checks: [{ type: "command", command: "npm test -- list" }],
    limits: { minutes: 30, tokens: DEFAULT_GOAL_LIMITS.tokens },
    otherAgent: false,
  });
});

it("leaves the decision to another agent when no check is chosen", async () => {
  await using screen = await render(<Panel onSubmit={vi.fn()} />);
  await screen.getByRole("checkbox", { name: "Use check 1" }).click();
  await expect.element(screen.getByText("Another agent decides")).toBeVisible();
});
