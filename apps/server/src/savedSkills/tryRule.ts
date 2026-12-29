import { SavedSkillError } from "@t3tools/contracts/savedSkills";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { makeCodexImprovement } from "./improvementCodex.ts";
import { countPairs, MIN_TASKS, runsOf, type RunOutcome } from "./trialDecision.ts";
import { runTrial } from "./trialRun.ts";

const failure = (detail: string) => new SavedSkillError({ reason: "agent-failed", detail });

/** Tests one rule with Codex on tasks of a project. It changes nothing in Fox or in the project. */
export const tryRule = Effect.fn("learning.tryRule")(function* (input: {
  readonly folder: string;
  readonly rule: string;
  readonly source: "past" | "made-up";
  readonly runs: number;
}) {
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
    run: Effect.fn("learning.runTask")(function* (id, change) {
      if (!(yield* codex.prepareTrial(false))) return;
      const task = tasks.find((item) => item.id === id)!;
      const checks = yield* codex.playWork(task, {
        name: "rule",
        description: "A rule for this project",
        instructions: change ? input.rule : "",
      });
      const outcome: RunOutcome = checks.task;
      yield* Console.error(
        `${++used}. ${change ? "with" : "without"} the rule: ${outcome} (${id.slice(0, 60)})`,
      );
      return outcome;
    }),
    save: () => Effect.void,
  }).pipe(Effect.ensuring(codex.release));
  if (!result) return yield* failure("The test stopped: Codex is not signed in any more.");
  return {
    source: input.source,
    verdict: result.verdict,
    ...countPairs(result.records),
    runs: result.records.reduce((sum, record) => sum + runsOf(record), 0),
    records: result.records,
  };
}, Effect.scoped);
