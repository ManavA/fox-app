import {
  AcrossProjectsPlan,
  Plan,
  WorkflowPlan,
  type PlanAppResult,
} from "@t3tools/contracts/commander";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";

import { typedByPerson } from "../auth/typedByPerson.ts";
import { projectLocationFlags } from "./config.ts";
import {
  jsonFlag,
  printJson,
  reportThreadErrors,
  type ThreadTools,
  ThreadUsageError,
  withThreadTools,
} from "./thread.ts";

const PlanResult = Schema.Struct({ plan: Plan });
const PlansResult = Schema.Struct({ plans: Schema.Array(Plan) });
const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json));

const EXAMPLE = `{
  "kind": "workflow",
  "title": "Write and review the price sheet",
  "order": "sequential",
  "steps": [
    {
      "id": "write", "name": "Writer", "project": "/home/me/shop", "branch": "main",
      "task": "Write PRICES.md and commit it.",
      "agent": { "instanceId": "codex", "model": "WRITER_MODEL" },
      "mode": "auto-accept-edits", "checks": ["test -s PRICES.md"]
    },
    {
      "id": "review", "name": "Reviewer", "project": "/home/me/shop", "branch": "main",
      "task": "Read PRICES.md and review it for accuracy.",
      "agent": { "instanceId": "codex", "model": "REVIEWER_MODEL" },
      "mode": "approval-required", "checks": ["test -s PRICES.md"]
    }
  ],
  "limits": { "atOnce": 1, "minutes": 30, "runsPerDay": 4 }
}`;
const decodeWorkflowPlan = Schema.decodeUnknownEffect(WorkflowPlan);
const decodeAcrossProjectsPlan = Schema.decodeUnknownEffect(AcrossProjectsPlan);
const FILE_HELP = [
  "The plan as a JSON file:",
  EXAMPLE,
  "Leave out `trigger` for a manual start. Set it to {kind: interval, minutes: 60} for a repeating schedule, {kind: at, at: an ISO timestamp with a time zone} for a single run, or {kind: change, project, branch, commits: local or pushed} to watch a branch. The project is its folder or ID. A step may also set prepare and env (names only). Each step names an installed agent instance, model and Fox permission mode. A sequential step in the same project starts from the verified result of the earlier step on that branch.",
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
    const target = /^\d{4}-\d{2}-\d{2}T/u.test(run.to) ? "" : ` to ${run.to.slice(0, 10)}`;
    yield* Console.log(`  ${run.kind} ${run.startedAt}${target} ${run.state}`);
    for (const app of run.apps) yield* Console.log(appLine(app));
  }
});

const planArgument = Argument.String("plan").pipe(Argument.withDescription("Plan id."));
const fileArgument = Argument.String("file").pipe(Argument.withDescription(FILE_HELP));

const readPlanFile = Effect.fn("cli.plan.readFile")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  const plan = yield* fs.readFileString(file).pipe(
    Effect.flatMap(decodeJson),
    Effect.mapError(
      (cause) => new ThreadUsageError({ detail: `${file} is not readable JSON.`, cause }),
    ),
  );
  const isModern = plan !== null && typeof plan === "object" && "kind" in plan;
  const validated = isModern
    ? decodeWorkflowPlan(plan).pipe(Effect.asVoid)
    : decodeAcrossProjectsPlan(plan).pipe(Effect.asVoid);
  yield* validated.pipe(
    Effect.mapError((cause) => new ThreadUsageError({ detail: cause.message, cause })),
  );
  return plan;
});

const callingThread = Effect.gen(function* () {
  const threadId = (yield* HostProcess.Environment).T3CODE_THREAD_ID?.trim();
  return threadId ? { threadId } : {};
});

const write = Effect.fn("cli.plan.write")(function* (
  tools: ThreadTools,
  flags: { readonly file: string; readonly json: boolean },
  planId?: string,
) {
  const plan = yield* readPlanFile(flags.file);
  const result = yield* tools.call(
    "t3_plan",
    {
      action: planId === undefined ? "draft" : "change",
      plan,
      ...(planId === undefined ? {} : { planId }),
      ...(yield* callingThread),
    },
    PlanResult,
  );
  yield* printPlan(result.plan, flags.json);
  if (!flags.json) {
    yield* Console.log(
      "Saved, not started. The person sees it as a card in this chat. fox plan start runs it.",
    );
  }
});

const draftCommand = Command.make("draft", {
  ...projectLocationFlags,
  file: fileArgument,
  json: jsonFlag,
}).pipe(
  Command.withDescription("Write a new plan for the person to look at first. It starts nothing."),
  Command.withHandler((flags) =>
    withThreadTools(flags, (tools) => write(tools, flags)).pipe(reportThreadErrors),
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
    withThreadTools(flags, (tools) => write(tools, flags, flags.plan)).pipe(reportThreadErrors),
  ),
);

const startCommand = Command.make("start", {
  ...projectLocationFlags,
  plan: Argument.String("plan").pipe(
    Argument.withDescription("A saved plan's id, or a plan as a JSON file, as for draft."),
  ),
  json: jsonFlag,
}).pipe(
  Command.withDescription(
    "Run a plan that the person asked for, at once. A plan with a trigger also stays on for it. Fox asks the person first if the work did not come from them.",
  ),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const startedByUser = typedByPerson(yield* HostProcess.Environment);
      yield* withThreadTools(
        { ...flags, startedByUser },
        Effect.fn("cli.plan.start")(function* (tools) {
          const given = flags.plan.endsWith(".json")
            ? { plan: yield* readPlanFile(flags.plan) }
            : { planId: flags.plan };
          const { plan } = yield* tools.call(
            "t3_plan",
            { action: "start", ...given, ...(yield* callingThread) },
            PlanResult,
          );
          yield* printPlan(plan, flags.json);
          if (!flags.json && plan.asks) {
            yield* Console.log("Not started yet. Fox asks the person on the card in this chat.");
          }
        }),
      );
    }).pipe(reportThreadErrors),
  ),
);

const listCommand = Command.make("list", { ...projectLocationFlags, json: jsonFlag }).pipe(
  Command.withDescription("List plans with their last runs, newest first."),
  Command.withHandler((flags) =>
    withThreadTools(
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
      withThreadTools(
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
    "Start, draft, read and stop multi-step agent plans. A request of the person starts at once; the card in the chat shows each step.",
  ),
  Command.withShortDescription("Start, draft, read and stop plans with several steps or projects."),
  Command.withSubcommands([
    startCommand,
    draftCommand,
    changeCommand,
    listCommand,
    single("read", "show", "Show a plan, its runs and what each app's checks said."),
    single("turn-off", "off", "Turn a plan off and stop its run."),
  ]),
);
