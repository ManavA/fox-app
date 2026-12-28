import { expect, it } from "@effect/vitest";
import { writerResult } from "./improvementWriter.ts";

it("scores only completed child pairs on fresh tasks", () => {
  const observations = Array.from({ length: 12 }, (_, index) => ({
    baseline: false,
    challenger: true,
    fresh: index !== 0,
  }));
  expect(writerResult(observations, 1)).toMatchObject({
    baseline: 0,
    candidate: 11,
    total: 11,
    verdict: "not-proven",
  });
  expect(
    writerResult(
      observations.map((pair) => ({ ...pair, fresh: true })),
      1,
    ),
  ).toEqual({
    baseline: 0,
    candidate: 12,
    total: 12,
    verdict: "kept",
  });
});
