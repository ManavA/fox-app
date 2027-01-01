import { RunId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { RunStep, RunStepList } from "@t3tools/contracts/runSteps";
import { describe, expect, it } from "vite-plus/test";

import { filesStep, markPosition, permanentAfter, playDelay } from "./runSteps.ts";

const step = (number: number, fields: Partial<RunStep> = {}): RunStep => ({
  itemId: TurnItemId.make(`item-${number}`),
  number,
  kind: "command",
  label: `step ${number}`,
  running: false,
  failed: false,
  files: "saved",
  ...fields,
});
const list = (steps: ReadonlyArray<RunStep>, startSaved = true): RunStepList => ({
  threadId: ThreadId.make("thread"),
  runId: RunId.make("run"),
  running: false,
  omitted: 0,
  startSaved,
  steps,
});

describe("playDelay", () => {
  it("follows the real time between steps, divided by the speed", () => {
    expect(playDelay(step(1, { endedAt: 0 }), step(2, { endedAt: 4_000 }), 1)).toBe(4_000);
    expect(playDelay(step(1, { endedAt: 0 }), step(2, { endedAt: 4_000 }), 4)).toBe(1_000);
  });
  it("cuts long waits and never flashes past a step", () => {
    expect(playDelay(step(1, { endedAt: 0 }), step(2, { endedAt: 900_000 }), 1)).toBe(10_000);
    expect(playDelay(step(1, { endedAt: 0 }), step(2, { endedAt: 5 }), 16)).toBe(60);
  });
});

describe("filesStep", () => {
  it("names the step whose files are shown", () => {
    const steps = [step(1), step(2, { files: "same" }), step(3, { files: "unsaved" })];
    expect(filesStep(list(steps), steps[2]!)).toBe(1);
    expect(filesStep(list(steps), steps[0]!)).toBe(1);
  });
  it("falls back to the start, and to nothing without one", () => {
    const steps = [step(1, { files: "unsaved" })];
    expect(filesStep(list(steps), steps[0]!)).toBe(0);
    expect(filesStep(list(steps, false), steps[0]!)).toBeNull();
  });
});

it("lists only the later steps that cannot be taken back", () => {
  const steps = [step(1, { permanent: "sent" }), step(2), step(3, { permanent: "pushed" })];
  expect(permanentAfter(list(steps), steps[1]!).map((entry) => entry.number)).toEqual([3]);
});

it("places marks under the middle of the thumb", () => {
  expect(markPosition(5, 10)).toBe("calc(8px + (100% - 16px) * 0.5)");
});
