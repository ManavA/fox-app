import * as NodeServices from "@effect/platform-node/NodeServices";
import { CommandId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { BotAction, BotProfile } from "@t3tools/contracts/bots";
import { PlanError } from "@t3tools/contracts/commander";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as PubSub from "effect/PubSub";
import * as TestClock from "effect/testing/TestClock";
import * as SqlClient from "effect/sql/SqlClient";

import { type AuthenticatedSession, mayApprovePlans } from "../src/auth/EnvironmentAuth.ts";
import * as BotChats from "../src/bots/BotChats.ts";
import * as Bots from "../src/bots/Bots.ts";
import * as BotStore from "../src/bots/BotStore.ts";
import * as Commander from "../src/commander/Commander.ts";
import type * as ProcessRunner from "../src/processRunner.ts";
import * as ProjectService from "../src/project/ProjectService.ts";
import * as ChatUsageService from "../src/usage/ChatUsageService.ts";
import { person } from "./CommanderFixtures.ts";
import { makeScheduledTaskServiceLayer } from "./ScheduledTaskHarness.ts";

export const projectId = ProjectId.make("shop");
export const profile: BotProfile = {
  name: "Reviewer",
  icon: "branch",
  role: "Report problems in new commits.",
  agent: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.5" },
  mode: "approval-required",
  projectId,
  runsPerDay: 4,
  minutesPerRun: 30,
};

/** A connection that Fox does not know to be the person, such as one an agent made in a shell. */
export const unknownApp = { ...person, subject: "cli-issued-token" } as AuthenticatedSession;

/** What `git` and `gh` say on this computer now. */
export const outputs = { current: "" };
const processRunner = {
  run: (input) =>
    Effect.sync(() => {
      const stdout = outputs.current;
      input.onStdoutChunk?.(new TextEncoder().encode(stdout));
      return {
        stdout,
        stderr: "",
        code: ChildProcessSpawner.ExitCode(0),
        timedOut: false,
        stdoutTruncated: false,
        stderrTruncated: false,
        stdoutInvalidUtf8: false,
        stderrInvalidUtf8: false,
      };
    }),
} as ProcessRunner.ProcessRunner["Service"];

const layerCommander = Layer.unwrap(
  Effect.map(PubSub.unbounded<void>(), (accessChanges) =>
    // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- Bots ask it only who may decide.
    Layer.mock(Commander.Commander)({
      accessChanges,
      checkAgent: Effect.fnUntraced(function* ({ agent }) {
        if (agent.instanceId !== "codex") {
          return yield* new PlanError({ code: "invalid", detail: "There is no such agent." });
        }
      }),
      mayApprove: (session) => Effect.succeed(mayApprovePlans(session)),
      standing: (session) => Effect.succeed({ mayApprove: mayApprovePlans(session) }),
    }),
  ),
);

/** The real Bots, scheduler and orchestrator on one database. No agent runs. */
export const layerBots = (sql: SqlClient.SqlClient) => {
  const layerSql = Layer.succeed(SqlClient.SqlClient, sql);
  return Bots.layer.pipe(
    Layer.provideMerge(BotStore.layer),
    Layer.provideMerge(
      makeScheduledTaskServiceLayer({
        sql,
        processRunner,
        scheduler: {
          register: (name, work) =>
            name !== "scheduled-tasks"
              ? Effect.void
              : Effect.sleep("1 minute").pipe(
                  Effect.andThen(work),
                  Effect.ignore,
                  Effect.forever,
                  Effect.forkScoped,
                  Effect.asVoid,
                ),
        },
      }),
    ),
    Layer.provideMerge(layerCommander),
    Layer.provideMerge(
      Layer.succeed(ChatUsageService.ChatUsageService, {
        read: () => Effect.succeed({ chats: [] }),
      }),
    ),
    Layer.provideMerge(BotChats.layer.pipe(Layer.provide(layerSql))),
  );
};

export const createProject = Effect.gen(function* () {
  const projects = yield* ProjectService.ProjectService;
  const files = yield* FileSystem.FileSystem;
  yield* projects.create({
    commandId: CommandId.make("create:shop"),
    projectId,
    title: "Shop",
    workspaceRoot: yield* files.makeTempDirectoryScoped(),
  });
}).pipe(Effect.provide(NodeServices.layer));

export const act = (action: BotAction, session = person) =>
  Effect.flatMap(Bots.Bots, (bots) => bots.act(action, session, Effect.succeed("Fox")));

/** The agents are done with everything they were sent. */
/** Lets time pass, and waits until the scheduler has dealt with what came due. */
export const pass = Effect.fnUntraced(function* (time: Duration.Input) {
  const sql = yield* SqlClient.SqlClient;
  yield* TestClock.adjust(time);
  const now = DateTime.formatIso(yield* DateTime.now);
  const due = sql`SELECT 1 FROM scheduled_tasks WHERE enabled = 1 AND next_run_at <= ${now}`;
  for (let look = 0; look < 400; look += 1) {
    yield* TestClock.withLive(Effect.sleep("5 millis"));
    if ((yield* due).length === 0) return;
  }
  return yield* Effect.die("The scheduler did not get to what came due.");
});

export const finishRuns = Effect.flatMap(
  SqlClient.SqlClient,
  (sql) =>
    sql`UPDATE orchestration_v2_projection_runs SET status = 'completed', completed_at = requested_at`,
);

export const sentPrompts = Effect.flatMap(
  SqlClient.SqlClient,
  (sql) => sql<{ readonly thread_id: string; readonly text: string }>`
    SELECT thread_id, json_extract(payload_json, '$.text') AS text
    FROM orchestration_v2_projection_messages ORDER BY created_at
  `,
);
