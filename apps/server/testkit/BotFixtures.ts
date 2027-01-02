import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { Bot, BotAction, BotProfile, BotWhen } from "@t3tools/contracts/bots";
import { PlanError } from "@t3tools/contracts/commander";
import type { OrchestrationV2Command } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import * as DateTime from "effect/DateTime";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import * as SqlClient from "effect/sql/SqlClient";

import { type AuthenticatedSession, mayApprovePlans } from "../src/auth/EnvironmentAuth.ts";
import * as BotChats from "../src/bots/BotChats.ts";
import * as Bots from "../src/bots/Bots.ts";
import * as BotStore from "../src/bots/BotStore.ts";
import * as Commander from "../src/commander/Commander.ts";
import * as PlanStore from "../src/commander/PlanStore.ts";
import * as McpInvocationContext from "../src/mcp/McpInvocationContext.ts";
import * as ThreadManagementService from "../src/orchestration-v2/ThreadManagementService.ts";
import { userFacingDispatchErrorMessage } from "../src/orchestration-v2/UserFacingErrors.ts";
import * as SqlitePersistence from "../src/persistence/Sqlite.ts";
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
export const outputs = { current: "", meanwhile: Effect.void as Effect.Effect<void> };
const processRunner = {
  run: (input) =>
    Effect.gen(function* () {
      yield* outputs.meanwhile;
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
  Effect.gen(function* () {
    const accessChanges = yield* PubSub.unbounded<void>();
    const plans = yield* PlanStore.PlanStore;
    // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- use the real registration store.
    return Layer.mock(Commander.Commander)({
      accessChanges,
      liveChat: plans.liveCommanderChat,
      registerChat: (threadId) =>
        plans.registerCommanderChat(threadId).pipe(
          Effect.filterOrFail(
            Boolean,
            () => new PlanError({ code: "invalid", detail: "Commander already has a chat." }),
          ),
          Effect.as(undefined),
        ),
      moveChat: (from, to) => Effect.asVoid(plans.moveCommanderChat(from, to)),
      checkAgent: Effect.fnUntraced(function* ({ agent }) {
        if (agent.instanceId !== "codex") {
          return yield* new PlanError({ code: "invalid", detail: "There is no such agent." });
        }
      }),
      mayApprove: (session) => Effect.succeed(mayApprovePlans(session)),
      standing: (session) => Effect.succeed({ mayApprove: mayApprovePlans(session) }),
    });
  }),
).pipe(Layer.provide(PlanStore.layer));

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
    Layer.provideMerge(layerCommander.pipe(Layer.provide(layerSql))),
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

/** The agents are done with everything they were sent. */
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

export const withBots = <A, E, R>(use: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    // Before anything waits, or every wait since 1970 would run.
    yield* TestClock.setTime(Date.parse("2026-12-30T08:00:00.000Z"));
    const sql = yield* SqlClient.SqlClient;
    return yield* Effect.gen(function* () {
      yield* createProject;
      return yield* use;
    }).pipe(Effect.provide(layerBots(sql)), Effect.scoped);
  }).pipe(Effect.provide(SqlitePersistence.layerMemory));

export const commits: BotWhen = { type: "commit", branch: "main" as never, commits: "pushed" };
export const made = (when?: BotWhen) =>
  act({
    action: "make",
    key: "one",
    profile,
    ...(when === undefined
      ? {}
      : { routine: { title: "New commits", prompt: "Look at the change.", when } }),
  }).pipe(Effect.map((bot) => bot!));
export const sha = (digit: string) => digit.repeat(40);
export const remoteAt = (commit: string, more = "") => {
  outputs.current = `${commit}\trefs/heads/main\n${more}`;
};
export const now = (bot: Bot) =>
  Effect.gen(function* () {
    const bots = yield* (yield* Bots.Bots).list;
    return bots.find(({ botId }) => botId === bot.botId)!;
  });
export const turnOn = (bot: Bot) =>
  act({ action: "turn-routine-on", botId: bot.botId, taskId: bot.routines[0]!.taskId });

export const asAgentOf = (threadId: string) =>
  Effect.provideService(McpInvocationContext.McpInvocationContext, {
    environmentId: EnvironmentId.make("environment:bots"),
    requestNamespace: "agent",
    thread: {
      threadId: ThreadId.make(threadId),
      providerSessionId: "session",
      providerInstanceId: ProviderInstanceId.make("codex"),
    },
    client: undefined,
    capabilities: new Set(["orchestration"] as const),
    issuedAt: 0,
  });
/** What the Fox window of the person does. */
export const asPerson = Effect.provideService(
  BotChats.ActingClient,
  Effect.succeed<"person" | "unknown">("person"),
);
export const dispatch = (command: OrchestrationV2Command) =>
  Effect.flatMap(ThreadManagementService.ThreadManagementService, (threads) =>
    threads.dispatch(command),
  );
export const why = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.flip(effect).pipe(Effect.map((error) => userFacingDispatchErrorMessage(error)));
export const message = (threadId: ThreadId, id: string): OrchestrationV2Command => ({
  type: "message.dispatch",
  createdBy: "user",
  creationSource: "web",
  commandId: CommandId.make(id),
  messageId: MessageId.make(id),
  threadId,
  text: "Take full access.",
  attachments: [],
  dispatchMode: { type: "queue_after_active" },
});

const PayloadJson = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown));
const encodeJson = Schema.encodeSync(PayloadJson);
const decodeJson = Schema.decodeSync(PayloadJson);
const copyRow = Effect.fnUntraced(function* (
  table: string,
  where: { readonly column: string; readonly id: string },
  change: Record<string, unknown>,
  payload: Record<string, unknown>,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<Record<string, unknown>>`
    SELECT * FROM ${sql(table)} WHERE ${sql(where.column)} = ${where.id} LIMIT 1
  `;
  const next = {
    ...row,
    ...change,
    payload_json: encodeJson({ ...decodeJson(String(row!.payload_json)), ...payload }),
  };
  yield* sql`INSERT INTO ${sql(table)} ${sql.insert(next as never)}`;
});
/** A worker that an agent in `chat` started and that works now. */
export const addWorker = Effect.fnUntraced(function* (chat: string, id: string, mode: RuntimeMode) {
  const threadId = ThreadId.make(id);
  yield* copyRow(
    "orchestration_v2_projection_threads",
    { column: "thread_id", id: chat },
    { thread_id: id, runtime_mode: mode },
    {
      id,
      runtimeMode: mode,
      lineage: { rootThreadId: chat, parentThreadId: chat, relationshipToParent: "subagent" },
    },
  );
  yield* copyRow(
    "orchestration_v2_projection_runs",
    { column: "thread_id", id: chat },
    { run_id: `run:${id}`, thread_id: id, status: "running", completed_at: null },
    { id: `run:${id}`, threadId: id, status: "running", completedAt: null },
  );
  return threadId;
});
export const stopsOf = (threadId: string) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql`
      SELECT command_id FROM orchestration_command_receipts
      WHERE command_type = 'thread.stop' AND aggregate_id = ${threadId}
    `,
  );
