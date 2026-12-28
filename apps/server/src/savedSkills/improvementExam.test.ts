import * as Effect from "effect/Effect";
import { expect, it } from "@effect/vitest";
import { buildImprovementExam } from "./improvementExam.ts";

it.effect("uses only stable offline failures and keeps the newest third hidden", () =>
  Effect.gen(function* () {
    const runs: string[] = [];
    const candidates = Array.from({ length: 17 }, (_, index) => ({
      id: String(index),
      root: "/project",
      baseline: "base",
      solution: "solution",
      test: "feature.test.mjs",
      prompt: "Fix the feature",
      editable: ["feature.mjs"],
      finishedAt: index,
    }));
    const exam = yield* buildImprovementExam(candidates, (task, revision, repetition) => {
      runs.push(`${task.id}:${revision}:${repetition}`);
      if (task.id === "0") return Effect.succeed("unavailable");
      if (task.id === "1" && repetition === 3) return Effect.succeed("passed");
      return Effect.succeed(revision === "before" ? "failed" : "passed");
    });
    expect(exam.map(({ id }) => id)).toEqual(candidates.slice(2).map(({ id }) => id));
    expect(exam.filter(({ hidden }) => hidden).map(({ id }) => id)).toEqual([
      "12",
      "13",
      "14",
      "15",
      "16",
    ]);
    expect(runs.filter((run) => run.startsWith("2:"))).toHaveLength(6);
  }),
);
