import { describe, expect, it } from "vite-plus/test";

import { firstBadStep, nextCheck, searchChecksAtMost, snapshotsToDrop } from "./stepRules.ts";

const DAY = 24 * 60 * 60 * 1000;
const row = (runId: string, seq: number, capturedAt = 0, newBytes = 1) => ({
  runId,
  seq,
  capturedAt,
  newBytes,
});
const limits = { perRun: 10, perThread: 100, bytesPerThread: 1_000, maxAgeMs: 14 * DAY };

describe("snapshotsToDrop", () => {
  it("keeps everything within the limits", () => {
    expect(snapshotsToDrop([row("a", 0), row("a", 1), row("a", 2)], limits, 0)).toEqual([]);
  });

  it("thins a long run and keeps its ends and its newest steps", () => {
    const rows = Array.from({ length: 40 }, (_, seq) => row("a", seq));
    const dropped = new Set(snapshotsToDrop(rows, limits, 0).map((entry) => entry.seq));
    const kept = rows.map((entry) => entry.seq).filter((seq) => !dropped.has(seq));
    expect(kept.length).toBeLessThanOrEqual(10);
    expect(kept).toEqual(expect.arrayContaining([0, 1, 38, 39]));
  });

  it("leaves the start, the first and the last snapshot of an old run", () => {
    const rows = Array.from({ length: 6 }, (_, seq) => row("a", seq, 0));
    const dropped = snapshotsToDrop(rows, limits, 15 * DAY).map((entry) => entry.seq);
    expect(dropped).toEqual([2, 3, 4]);
  });

  it("frees space from the oldest run first", () => {
    const rows = [
      ...Array.from({ length: 5 }, (_, seq) => row("old", seq, 1, 200)),
      ...Array.from({ length: 5 }, (_, seq) => row("new", seq, 2, 50)),
    ];
    const dropped = snapshotsToDrop(rows, limits, 2);
    expect(dropped.every((entry) => entry.runId === "old")).toBe(true);
    expect(dropped.length).toBeGreaterThan(0);
  });
});

describe("the search for the first failing step", () => {
  const run = (count: number, passes: (index: number) => boolean | null) => {
    const results = new Map<number, "passed" | "failed" | "skipped">();
    for (;;) {
      const next = nextCheck(count, results);
      if (next === null) return { results, end: firstBadStep(count, results) };
      const passed = passes(next);
      results.set(next, passed === null ? "skipped" : passed ? "passed" : "failed");
    }
  };

  it.each([1, 2, 31, 63, 64])("finds a fault planted at step %i of 64", (bad) => {
    const { results, end } = run(65, (index) => index < bad);
    expect(end).toEqual({ state: "found", good: bad - 1, bad });
    expect(results.size).toBeLessThanOrEqual(searchChecksAtMost(65));
  });

  it("stops after one check when the command passes at the end", () => {
    const { results, end } = run(65, () => true);
    expect(end).toEqual({ state: "passes_at_end" });
    expect(results.size).toBe(1);
  });

  it("stops after two checks when it already fails at the start", () => {
    const { results, end } = run(65, () => false);
    expect(end).toEqual({ state: "fails_at_start" });
    expect(results.size).toBe(2);
  });

  it("goes around steps that cannot be checked and says between which it lies", () => {
    const { end } = run(9, (index) => (index === 4 || index === 5 ? null : index < 5));
    expect(end).toEqual({ state: "unclear", good: 3, bad: 6 });
  });
});
