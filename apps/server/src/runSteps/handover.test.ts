import { TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { RunStep } from "@t3tools/contracts/runSteps";
import { expect, it } from "vite-plus/test";

import { handoverMessage } from "./handover.ts";

const steps = (count: number): ReadonlyArray<RunStep> =>
  Array.from({ length: count }, (_, index) => ({
    itemId: TurnItemId.make(`item-${index}`),
    number: index + 1,
    kind: "command",
    label: `command number ${index + 1} ${"x".repeat(80)}`,
    running: false,
    failed: index === 1,
    files: "saved",
    ...(index === 2 ? { permanent: "pushed" as const } : {}),
  }));

it("starts with the person's words and leaves out what came after the step", () => {
  const text = handoverMessage({
    instructions: "  Use the other library.  ",
    step: 3,
    steps: steps(5),
    conversation: [
      { type: "user_message", text: "Add a parser" },
      { type: "assistant_message", text: "I will read the code first." },
    ],
  });
  expect(text.startsWith("Use the other library.\n")).toBe(true);
  expect(text).toContain("Add a parser");
  expect(text).toContain("I will read the code first.");
  expect(text).toContain("2. command number 2");
  expect(text).toContain("(failed)");
  expect(text).toContain("(pushed, not undone)");
  expect(text).not.toContain("command number 4");
});

it("stays short after a long run and keeps the newest steps", () => {
  const text = handoverMessage({
    instructions: "Go on",
    step: 1_000,
    steps: steps(1_000),
    conversation: [
      { type: "user_message", text: "r".repeat(50_000) },
      { type: "assistant_message", text: `${"s".repeat(50_000)}the end` },
    ],
  });
  expect(text.length).toBeLessThan(13_000);
  expect(text).toContain("1000. command number 1000");
  expect(text).toContain("the end");
  expect(text).toMatch(/\[\d+ earlier steps left out\]/);
});
