import { describe, expect, it } from "vite-plus/test";
import { suggestRaceWinner } from "./raceComparison.ts";

const row = (
  workerId: string,
  checks: "passed" | "failed" | "none",
  callers: number | null,
  lines: number,
) => ({ workerId, checks, callers, files: 1, lines });

describe("race suggestion", () => {
  it("prefers passing checks, then fewer missed callers, then fewer changed lines", () => {
    expect(
      suggestRaceWinner([
        row("failed", "failed", 0, 1),
        row("missed", "passed", 1, 2),
        row("large", "passed", 0, 8),
        row("small", "passed", 0, 4),
      ]),
    ).toEqual({ workerId: "small", reason: "smallest-change" });
    expect(suggestRaceWinner([row("a", "passed", 0, 9), row("b", "failed", 0, 1)])).toEqual({
      workerId: "a",
      reason: "checks-passed",
    });
    expect(suggestRaceWinner([row("a", "none", 0, 9), row("b", "none", 1, 1)])).toEqual({
      workerId: "a",
      reason: "fewer-callers",
    });
  });

  it("uses change size when callers are unknown and leaves ties undecided", () => {
    expect(suggestRaceWinner([row("a", "none", null, 2), row("b", "none", 0, 4)])).toEqual({
      workerId: "a",
      reason: "smallest-change",
    });
    expect(suggestRaceWinner([row("a", "none", null, 2), row("b", "none", 0, 2)])).toBeNull();
  });

  it("leaves a single result without a suggestion", () => {
    expect(suggestRaceWinner([row("a", "passed", 0, 2)])).toBeNull();
  });
});
