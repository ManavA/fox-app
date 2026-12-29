import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as References from "effect/References";
import * as Command from "effect/cli/Command";
import * as Argument from "effect/cli/Argument";
import * as Flag from "effect/cli/Flag";
import * as GlobalFlag from "effect/cli/GlobalFlag";

import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProcessRunner from "../processRunner.ts";
import { countTrialCases } from "../savedSkills/countTrialCases.ts";
import { findWorkTasks } from "../savedSkills/findWorkTasks.ts";
import type { CaseGap } from "../savedSkills/trialCases.ts";
import { RUNS_PER_TRIAL } from "../savedSkills/trialDecision.ts";
import { tryRule } from "../savedSkills/tryRule.ts";
import type { WorkGap } from "../savedSkills/workTasks.ts";
import { authLocationFlags, resolveCliAuthConfig } from "./config.ts";
import { jsonFlag, printJson } from "./thread.ts";

const reasons: Record<CaseGap, string> = {
  "no-run": "imported, or never started in Fox",
  continued: "fork, or continued after an import",
  message: "first message empty, too long or with a file",
  personal: "first message holds a key or a personal detail",
  "no-check": "no npm script or node --test check",
  "never-passed": "checks never passed",
  "not-saved": "files at the start were not saved",
  "files-gone": "saved files are gone",
  subfolder: "project is in a subfolder of its repository",
  "no-change": "no source change, or too many",
  packages: "installed packages do not match",
  "not-reproduced": "checks did not fail before and pass after",
  duplicate: "same task again",
};

const countCommand = Command.make("count", {
  ...authLocationFlags,
  json: jsonFlag,
  project: Flag.String("project").pipe(
    Flag.withDescription("Folder of one project. Without it, all projects."),
    Flag.optional,
  ),
}).pipe(
  Command.withDescription(
    "Count the past tasks that learning can test on. Runs each project's checks in a sandbox without network. No model runs, and Fox's data stays as it is.",
  ),
  Command.withHandler(
    Effect.fn("cli.learning.count")(function* (flags) {
      const config = yield* resolveCliAuthConfig(flags, yield* GlobalFlag.LogLevel, {
        quietLogs: true,
        prepareDirectories: false,
      });
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = Option.getOrUndefined(Option.map(flags.project, (item) => path.resolve(item)));
      const counts = (yield* fs.exists(config.dbPath))
        ? yield* countTrialCases(root).pipe(
            Effect.provide(
              Layer.mergeAll(ProjectionStore.layer, ProjectStore.layer, ProcessRunner.layer).pipe(
                Layer.provide(NodeSqliteClient.layer({ filename: config.dbPath, readonly: true })),
              ),
            ),
            Effect.provideService(References.MinimumLogLevel, "Error"),
          )
        : [];
      if (flags.json) return yield* printJson(counts);
      if (counts.length === 0) {
        return yield* Console.log(`No matching project in ${config.baseDir}.`);
      }
      for (const { project, chats, failed, worked, gaps } of counts) {
        yield* Console.log(`${project}: ${failed} failed, ${worked} worked, of ${chats} chats`);
        for (const [gap, count] of Object.entries(gaps)) {
          yield* Console.log(`  ${count}  ${reasons[gap as CaseGap]}`);
        }
      }
    }),
  ),
);

const workReasons: Record<WorkGap, string> = {
  "no-tests": "changes no test",
  "too-large": "changes too much for one task",
  "unknown-names": "its tests need too many new names",
  "no-command": "no known test command",
  "cannot-run": "its tests cannot run here, often because its packages are not installed",
  "passes-before": "its tests pass without the change",
  "fails-after": "its tests fail with the change",
  "no-example": "its failing tests cannot be put into words",
  unstable: "its tests change their mind",
  "no-fault": "tests notice no small fault",
  "found-by-build": "the build finds the fault",
};

const tasksCommand = Command.make("tasks", {
  folder: Argument.String("folder").pipe(Argument.withDescription("A Git project.")),
  wanted: Flag.Int("wanted").pipe(
    Flag.withDescription("Stop at this many tasks from each source."),
    Flag.withDefault(12),
  ),
  source: Flag.Literals("source", ["past", "made-up", "both"]).pipe(Flag.withDefault("both")),
  json: jsonFlag,
}).pipe(
  Command.withDescription(
    "Find tasks to test learning with in a project's Git history, and make some with small faults. Runs the project's tests in a sandbox without network. No model runs, and the project stays as it is.",
  ),
  Command.withHandler(
    Effect.fn("cli.learning.tasks")(function* ({ folder, wanted, source, json }) {
      const counts = yield* findWorkTasks(folder, wanted, source).pipe(
        Effect.provide(ProcessRunner.layer),
      );
      if (json) return yield* printJson(counts);
      for (const [name, count] of [
        ["Past work", counts.past],
        ["Made-up faults", counts.madeUp],
      ] as const) {
        if (!count) continue;
        yield* Console.log(`${name}: ${count.tasks.length} tasks, looked at ${count.looked}`);
        for (const [gap, number] of Object.entries(count.gaps)) {
          yield* Console.log(`  ${number}  ${workReasons[gap as WorkGap]}`);
        }
      }
    }),
  ),
);

type TryResult = Effect.Success<ReturnType<typeof tryRule>>;

/** The verdict and what decided it, in one or two plain lines. */
function resultLines(result: TryResult): ReadonlyArray<string> {
  if (result.why === "cannot-be-tested") {
    return [
      "Cannot be tested: Fox has no check that shows whether an agent keeps to this rule.",
      "You can still turn it on yourself.",
    ];
  }
  const { verdict, why, measure } = result;
  const { by, count, of, without = 0, percent = 0 } = measure;
  const amount = `${Math.abs(percent)}% ${percent > 0 ? "more" : "less"} work`;
  const line =
    by === "result"
      ? `Solved ${count} of ${of} tasks with it, ${without} without it.`
      : by === "habit"
        ? `Done as the rule asks in ${count} of ${of} tasks with it, ${without} without it.`
        : verdict === "unclear"
          ? "Same result, no clear difference in work."
          : `Same result with ${amount} in ${count} of ${of} tasks.`;
  const heading = {
    helped: "The rule helps.",
    harmed: "The rule breaks work.",
    "costs-more": "The rule costs more.",
    unclear:
      why === "blocked"
        ? "Nothing was tested, because no run gave a result. The reasons are above."
        : why === "already"
          ? "Codex already does this without the rule."
          : why === "out-of-reach"
            ? "Too few runs or solved tasks to tell."
            : "No clear gain.",
  }[verdict];
  return why === "blocked" || of === 0 ? [heading] : [heading, line];
}

const tryCommand = Command.make("try", {
  folder: Argument.String("folder").pipe(Argument.withDescription("A Git project.")),
  rule: Flag.String("rule").pipe(Flag.withDescription("The rule to test, as one sentence.")),
  source: Flag.Literals("source", ["past", "made-up"]).pipe(Flag.withDefault("past")),
  runs: Flag.Int("runs").pipe(
    Flag.withDescription("The most Codex runs to use, up to 40."),
    Flag.withDefault(RUNS_PER_TRIAL),
  ),
  measure: Flag.Literals("measure", ["work", "habit"]).pipe(
    Flag.withDescription(
      "What decides: the work at the same result, or whether Codex does as the rule asks. Without it, Fox takes the habit if it can check it.",
    ),
    Flag.optional,
  ),
  json: jsonFlag,
}).pipe(
  Command.withDescription(
    "Test one rule: Codex does tasks of a project with and without it. This uses your Codex subscription. It turns nothing on.",
  ),
  Command.withHandler(
    Effect.fn("cli.learning.try")(function* ({ folder, rule, source, runs, measure, json }) {
      const result = yield* tryRule({
        folder,
        rule,
        source,
        runs: Math.min(RUNS_PER_TRIAL, runs),
        measure: Option.getOrUndefined(measure),
      }).pipe(Effect.provide(ProcessRunner.layer));
      if (json) return yield* printJson(result);
      const place = source === "past" ? "past work" : "made-up faults";
      yield* Console.log(
        [
          ...resultLines(result),
          ...(result.runs > 0 ? [`Tested on ${place}.`] : []),
          `Codex runs: ${result.runs}`,
        ].join("\n"),
      );
    }),
  ),
);

export const learningCommand = Command.make("learning").pipe(
  Command.withDescription("Find tasks that learning can test on, and test a rule on them."),
  Command.withSubcommands([countCommand, tasksCommand, tryCommand]),
);
