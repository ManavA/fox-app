import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as References from "effect/References";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as GlobalFlag from "effect/cli/GlobalFlag";

import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProcessRunner from "../processRunner.ts";
import { countTrialCases } from "../savedSkills/countTrialCases.ts";
import type { CaseGap } from "../savedSkills/trialCases.ts";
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

export const learningCommand = Command.make("learning").pipe(
  Command.withDescription("Count the past tasks that learning can test on. No model runs."),
  Command.withSubcommands([countCommand]),
);
