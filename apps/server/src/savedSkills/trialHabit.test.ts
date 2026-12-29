import { expect, it } from "@effect/vitest";

import { habitOf } from "./trialHabit.ts";
import { readEvents, type AgentSteps } from "./trialEvents.ts";

const did = (steps: AgentSteps["steps"], diff = ""): AgentSteps => ({ steps, diff });
const ran = (...commands: string[]) => did(commands.map((command) => ({ command })));

it("checks which program was used", () => {
  const habit = habitOf("Use pnpm, never npm.")!;
  expect(habit.holds(ran("cd app && pnpm install", "rg 'npm test' README.md"))).toBe(true);
  expect(habit.holds(ran("pnpm install", "cd app && CI=1 npm test"))).toBe(false);
  expect(habitOf("Use `uv run` instead of `pip install`.")!.holds(ran("pip install x"))).toBe(
    false,
  );
});

it("checks that tests ran after the last edit", () => {
  const habit = habitOf("Before you finish, run the test files of the code you changed.")!;
  const edit = { edited: true } as const;
  expect(habit.holds(did([edit, { command: "python3 -m pytest tests/test_a.py" }]))).toBe(true);
  expect(habit.holds(did([{ command: "pytest" }, edit]))).toBe(false);
  expect(habit.holds(did([edit, { command: "cat pytest.ini" }]))).toBe(false);
  // Codex reports no edit for these.
  expect(habit.holds(ran("pytest", "sed -i 's/a/b/' a.py"))).toBe(false);
  expect(habit.holds(ran("sed -i 's/a/b/' a.py\nPYTHONPATH=src python -m pytest -q"))).toBe(true);

  expect(habitOf("Runs the test file it changed")).toBeDefined();

  const exact = habitOf("Before finishing, run npm run lint and fix any failures.")!;
  expect(exact.holds(did([edit, { command: "npm run lint" }]))).toBe(true);
  expect(exact.holds(did([edit, { command: "npm test" }]))).toBe(false);
});

it("checks comments in the added lines", () => {
  const diff = (...lines: string[]) =>
    did([], `+++ b/src/a.py\n@@ -1 +1 @@\n${lines.map((line) => `+${line}`).join("\n")}\n`);
  const blocks = habitOf("Add no comment blocks.")!;
  expect(blocks.holds(diff("# one", "x = 1", "# two"))).toBe(true);
  expect(blocks.holds(diff("    # one", "    # two"))).toBe(false);
  expect(habitOf("Never add comments.")!.holds(diff("# one", "x = 1"))).toBe(false);
});

it("makes no check for a rule that a program cannot decide", () => {
  for (const rule of [
    "Write clear code.",
    "If npm test fails, fix the reported error before running it again.",
    "Never use npm, use npm.",
    "Do not run tests.",
    "Explain why in the comments.",
    "",
  ]) {
    expect(habitOf(rule), rule).toBeUndefined();
  }
});

it("reads tokens, commands and edits from Codex events", () => {
  const events = readEvents();
  const lines = [
    { type: "turn.started" },
    {
      type: "item.completed",
      item: { type: "command_execution", command: "/bin/bash -lc 'echo '\\''a'\\'' && pytest'" },
    },
    {
      type: "item.completed",
      item: { type: "command_execution", command: `/bin/bash -lc "rg \\"a\\" "'$HOME'` },
    },
    { type: "item.completed", item: { type: "file_change", changes: [] } },
    {
      type: "turn.completed",
      usage: { input_tokens: 1_000, cached_input_tokens: 900, output_tokens: 50 },
    },
  ].map((event) => `${JSON.stringify(event)}\n`);
  const text = `not json\n${lines.join("")}`;
  // Output comes in pieces that end anywhere.
  events.add(text.slice(0, 70));
  events.add(text.slice(70));
  expect(events.result()).toEqual({
    tokens: 1_050,
    steps: [{ command: "echo 'a' && pytest" }, { command: 'rg "a" $HOME' }, { edited: true }],
  });
});
