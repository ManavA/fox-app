import { SavedSkillError, type SkillTrialProblem } from "@t3tools/contracts/savedSkills";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { makeCodexImprovement } from "./improvementCodex.ts";
import { measureOf, MIN_TASKS, runsOf, type TaskRecord } from "./trialDecision.ts";
import { habitOf } from "./trialHabit.ts";
import type { RunResult } from "./trialProblem.ts";
import { runTrial } from "./trialRun.ts";

const problemTexts: Readonly<Record<SkillTrialProblem, string>> = {
  "agent-missing": "Codex is not installed",
  "agent-settings": "this computer has shared Codex settings in /etc/codex",
  "sign-in": "Codex is not signed in",
  "usage-limit": "the Codex usage limit is reached",
  "agent-failed": "Codex stopped with an error",
  "agent-timeout": "Codex reached the time limit",
  sandbox: "the sandbox could not start",
  packages: "the project's packages could not be used",
  tools: "a program for the tests is missing",
  checkout: "Git could not prepare the files",
  "judge-timeout": "the tests took too long",
  "judge-silent": "the tests gave no result",
};

const failure = (detail: string) => new SavedSkillError({ reason: "agent-failed", detail });

/** Tests one rule with Codex on tasks of a project. It changes nothing in Fox or in the project. */
export const tryRule = Effect.fn("learning.tryRule")(function* (input: {
  readonly folder: string;
  readonly rule: string;
  readonly source: "past" | "made-up";
  readonly runs: number;
  /** Without it, the habit decides if the rule has a check, and the work if not. */
  readonly measure?: "work" | "habit" | undefined;
}) {
  const check = habitOf(input.rule);
  const checkable = check !== undefined;
  if (input.measure === "habit" && !check) {
    return {
      source: input.source,
      verdict: "unclear" as const,
      why: "cannot-be-tested" as const,
      checkable,
      runs: 0,
      records: [] as readonly TaskRecord[],
    };
  }
  const habit = input.measure === "work" ? undefined : check;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const state = yield* fs.makeTempDirectoryScoped({ prefix: "fox-learning-" });
  const codex = yield* makeCodexImprovement(state);
  const folder = path.resolve(input.folder);
  yield* Console.error("Looking for tasks. This runs the project's tests and can take an hour.");
  const tasks = yield* codex.workTasks(folder, input.rule, undefined, input.source);
  yield* Console.error(`${tasks.length} tasks.`);
  if (tasks.length < MIN_TASKS) return yield* failure(`A test needs ${MIN_TASKS} tasks.`);
  if (!(yield* codex.prepareTrial(true))) return yield* failure("Sign in to Codex first.");
  let used = 0;
  const result = yield* runTrial({
    records: tasks.map(({ id }) => ({ id })),
    runs: input.runs,
    habit,
    run: Effect.fn("learning.runTask")(function* (id, change) {
      if (!(yield* codex.prepareTrial(false))) return;
      const task = tasks.find((item) => item.id === id)!;
      const { checks, ...note } = yield* codex.playWork(task, {
        name: "rule",
        description: "A rule for this project",
        instructions: change ? input.rule : "",
      });
      const result: RunResult = { outcome: checks.task, ...note };
      const kept =
        habit && result.did ? (habit.holds(result.did) ? ", as asked" : ", not as asked") : "";
      const tokens = result.did?.tokens ? `, ${result.did.tokens} tokens` : "";
      const why = result.reason ? `, ${problemTexts[result.reason]}` : "";
      yield* Console.error(
        `${++used}. ${change ? "with" : "without"} the rule: ${result.outcome}${kept}${tokens}${why} (${id.slice(0, 80)})${result.detail ? `\n   ${result.detail}` : ""}`,
      );
      return result;
    }),
    save: () => Effect.void,
  }).pipe(Effect.ensuring(codex.release));
  if (!result) return yield* failure("The test stopped: Codex is not signed in any more.");
  return {
    source: input.source,
    verdict: result.verdict,
    ...(result.why ? { why: result.why } : {}),
    checkable,
    measure: measureOf(result.records, result.by),
    runs: result.records.reduce((sum, record) => sum + runsOf(record), 0),
    records: result.records,
  };
}, Effect.scoped);
