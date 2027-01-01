import { Plan, type PlanAppResult } from "@t3tools/contracts/commander";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";

import { projectLocationFlags } from "./config.ts";
import {
  jsonFlag,
  printJson,
  reportThreadErrors,
  type ThreadTools,
  ThreadUsageError,
  withLocalThreadTools,
} from "./thread.ts";

const PlanResult = Schema.Struct({ plan: Plan });
const PlansResult = Schema.Struct({ plans: Schema.Array(Plan) });
const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json));

const EXAMPLE = `{
  "title": "Keep the apps on the newest price library",
  "when": { "project": "/home/me/price", "branch": "main", "commits": "pushed" },
  "task": "Bring the app to this version of the library. Change only what the new version needs.",
  "apps": [
    { "project": "/home/me/shop", "name": "Shop", "prepare": "npm ci", "checks": ["npm test"] }
  ],
  "agent": { "instanceId": "codex", "model": "MODEL" },
  "mode": "auto-accept-edits",
  "limits": { "atOnce": 2, "minutes": 30, "runsPerDay": 4 }
}`;
const FILE_HELP = [
  "The plan as a JSON file:",
  EXAMPLE,
  "`project` is a project's folder or id. Fox replaces `name` by the project's own name. `commits` is pushed (the branch on origin) or local (the branch in the folder). `prepare` runs before the checks in each clean copy. An app can also have `env`, names of variables its checks need, and `note`, one more thing the agent must know there. `mode` is approval-required, auto-accept-edits, auto or full-access. A wrong agent or model is answered with the ones there are.",
].join("\n");

const appLine = (app: PlanAppResult) =>
  [
    `    ${app.name}: ${app.status}`,
    ...(app.problem === null ? [] : [app.problem]),
    ...(app.changedTests.length === 0 ? [] : [`changed checks: ${app.changedTests.join(", ")}`]),
    ...(app.detail === null ? [] : [app.detail]),
  ].join("  ");

const printPlan = Effect.fn("cli.plan.print")(function* (plan: Plan, json: boolean) {
  if (json) return yield* printJson(plan);
  const approved = plan.approved === null ? "" : `, version ${plan.approved.version} is turned on`;
  yield* Console.log(
    `${plan.planId}  ${plan.state}  ${plan.body.title}  (version ${plan.version}${plan.state === "on" ? approved : ""})`,
  );
  for (const run of plan.runs) {
    yield* Console.log(`  ${run.kind} ${run.startedAt} to ${run.to.slice(0, 10)}  ${run.state}`);
    for (const app of run.apps) yield* Console.log(appLine(app));
  }
});

const planArgument = Argument.String("plan").pipe(Argument.withDescription("Plan id."));
const fileArgument = Argument.String("file").pipe(Argument.withDescription(FILE_HELP));

const write = Effect.fn("cli.plan.write")(function* (
  tools: ThreadTools,
  flags: { readonly file: string; readonly json: boolean },
  planId?: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const plan = yield* fs.readFileString(flags.file).pipe(
    Effect.flatMap(decodeJson),
    Effect.mapError(
      (cause) => new ThreadUsageError({ detail: `${flags.file} is not readable JSON.`, cause }),
    ),
  );
  const threadId = (yield* HostProcess.Environment).T3CODE_THREAD_ID?.trim();
  const result = yield* tools.call(
    "t3_plan",
    {
      action: planId === undefined ? "draft" : "change",
      plan,
      ...(planId === undefined ? {} : { planId }),
      ...(threadId ? { threadId } : {}),
    },
    PlanResult,
  );
  yield* printPlan(result.plan, flags.json);
  if (!flags.json) {
    yield* Console.log(
      "The person sees it as a card in this chat. Only they can try it or turn it on there.",
    );
  }
});

const draftCommand = Command.make("draft", {
  ...projectLocationFlags,
  file: fileArgument,
  json: jsonFlag,
}).pipe(
  Command.withDescription("Write a new plan for the person to look at. It starts nothing."),
  Command.withHandler((flags) =>
    withLocalThreadTools(flags, (tools) => write(tools, flags)).pipe(reportThreadErrors),
  ),
);

const changeCommand = Command.make("change", {
  ...projectLocationFlags,
  plan: planArgument,
  file: fileArgument,
  json: jsonFlag,
}).pipe(
  Command.withDescription(
    "Write the next version of a plan. A version that is turned on goes on until the person turns on the new one.",
  ),
  Command.withHandler((flags) =>
    withLocalThreadTools(flags, (tools) => write(tools, flags, flags.plan)).pipe(
      reportThreadErrors,
    ),
  ),
);

const listCommand = Command.make("list", { ...projectLocationFlags, json: jsonFlag }).pipe(
  Command.withDescription("List plans with their last runs, newest first."),
  Command.withHandler((flags) =>
    withLocalThreadTools(
      flags,
      Effect.fn("cli.plan.list")(function* (tools) {
        const { plans } = yield* tools.call("t3_plan", { action: "list" }, PlansResult);
        if (flags.json) return yield* printJson(plans);
        for (const plan of plans) yield* printPlan(plan, false);
      }),
    ).pipe(reportThreadErrors),
  ),
);

const single = (name: "read" | "turn-off", command: string, description: string) =>
  Command.make(command, { ...projectLocationFlags, plan: planArgument, json: jsonFlag }).pipe(
    Command.withDescription(description),
    Command.withHandler((flags) =>
      withLocalThreadTools(
        flags,
        Effect.fn(`cli.plan.${command}`)(function* (tools) {
          const { plan } = yield* tools.call(
            "t3_plan",
            { action: name, planId: flags.plan },
            PlanResult,
          );
          yield* printPlan(plan, flags.json);
        }),
      ).pipe(reportThreadErrors),
    ),
  );

export const planCommand = Command.make("plan").pipe(
  Command.withDescription(
    "Plans: when a branch gets new commits, an agent brings each chosen project up to date in its own copy, and Fox runs that project's checks on the commit. Draft, read and stop them here. Trying a plan and turning it on is the person's, in the app.",
  ),
  Command.withShortDescription(
    "Draft, read and stop plans that carry a change into several projects.",
  ),
  Command.withSubcommands([
    draftCommand,
    changeCommand,
    listCommand,
    single("read", "show", "Show a plan, its runs and what each app's checks said."),
    single("turn-off", "off", "Turn a plan off and stop its run."),
  ]),
);
