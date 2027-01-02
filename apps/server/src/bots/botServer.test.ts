// oxlint-disable effecttsgo/node-builtin-import -- Starts and stops the real server as the desktop app does.
import * as NodeFS from "node:fs";
import * as NodeSqlite from "node:sqlite";

import { expect, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { Bot, BotAction } from "@t3tools/contracts/bots";
import { RESTART_UNKNOWN_SEND_NOTICE } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { connect, makeHome, startServer, until, uuid } from "../../testkit/DesktopServer.ts";
import { mcpToolSession } from "../mcp/AcpMcpStdioBridge.ts";
import { STARTS_NO_RUNS } from "./BotChats.ts";

const projectId = ProjectId.make("project");
const make = (prompt: string): BotAction => ({
  action: "make",
  key: "one",
  profile: {
    name: "Reporter",
    icon: "sun",
    role: "ROLE-TEXT",
    agent: { instanceId: ProviderInstanceId.make("scripted"), model: "default" },
    mode: "approval-required",
    projectId,
    runsPerDay: 4,
    minutesPerRun: 30,
  },
  routine: { title: "Report", prompt, when: { type: "time", timeOfDay: "09:00" } },
});
const decodeServers = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Array(
      Schema.Struct({
        env: Schema.Array(Schema.Struct({ name: Schema.String, value: Schema.String })),
      }),
    ),
  ),
);
const freePort = Effect.flatMap(NetService.NetService, (net) =>
  net.reserveLoopbackPort("127.0.0.1"),
);
const unix = HostProcess.Platform.defaultValue() !== "win32";

it.live.runIf(unix)(
  "a routine runs with no window open, and a server that dies in the run starts no second one",
  () =>
    Effect.gen(function* () {
      const { home, file } = yield* makeHome();
      const port = yield* freePort;
      const prompts = () => NodeFS.readFileSync(file("prompts"), "utf8").match(/say-R1/gu) ?? [];
      const before = yield* startServer(home, port);
      const bot = yield* Effect.gen(function* () {
        const { client, createProject } = yield* connect(port);
        yield* createProject(projectId, file("project"));
        const made = (yield* client["bot.action"](make("say-R1 [work]")))!;
        yield* client["bot.action"]({
          action: "turn-routine-on",
          botId: made.botId,
          taskId: made.routines[0]!.taskId,
        });
        return made;
      }).pipe(Effect.scoped);

      const database = new NodeSqlite.DatabaseSync(file("userdata", "statev2.sqlite"));
      const justNow = DateTime.formatIso(DateTime.subtract(yield* DateTime.now, { seconds: 1 }));
      database.prepare("UPDATE scheduled_tasks SET next_run_at = ?").run(justNow);
      database.close();
      yield* until("the run", Effect.sync(prompts), (found) => found.length === 1);
      yield* Effect.promise(() => before.stop("SIGKILL"));

      yield* startServer(home, port);
      const { client, send } = yield* connect(port);
      const now = client["bot.subscribe"]({}).pipe(
        Stream.runHead,
        Effect.map((list) => Option.getOrThrow(list).bots[0]!),
      );
      const after: Bot = yield* now;
      expect(after).toMatchObject({
        botId: bot.botId,
        runsToday: 1,
        routines: [{ enabled: true }],
      });
      const chat = client["orchestration.getThreadProjection"]({
        threadId: after.routines[0]!.threadId!,
      });
      yield* until("its end", chat, ({ runs }) => runs.every(({ status }) => status !== "running"));
      yield* send(bot.homeThreadId, "say-H1");
      yield* until(
        "the answer in the lasting chat",
        client["orchestration.getThreadProjection"]({ threadId: bot.homeThreadId }),
        ({ runs }) => runs[0]?.status === "completed",
      );
      expect(NodeFS.readFileSync(file("prompts"), "utf8")).toContain("ROLE-TEXT");
      expect(prompts()).toHaveLength(1);
    }).pipe(Effect.scoped, Effect.provide(NetService.layer)),
);

it.live.runIf(unix)(
  "a routine whose server dies between the send and its record is not sent again, and the chat says so",
  () =>
    Effect.gen(function* () {
      const { home, file } = yield* makeHome();
      const port = yield* freePort;
      const prompts = () => NodeFS.readFileSync(file("prompts"), "utf8").match(/say-R1/gu) ?? [];
      const before = yield* startServer(home, port);
      yield* Effect.gen(function* () {
        const { client, createProject } = yield* connect(port);
        yield* createProject(projectId, file("project"));
        const made = (yield* client["bot.action"](make("say-R1")))!;
        yield* client["bot.action"]({
          action: "turn-routine-on",
          botId: made.botId,
          taskId: made.routines[0]!.taskId,
        });
      }).pipe(Effect.scoped);

      const edit = (change: (database: NodeSqlite.DatabaseSync) => void) => {
        const database = new NodeSqlite.DatabaseSync(file("userdata", "statev2.sqlite"));
        change(database);
        database.close();
      };
      const justNow = DateTime.formatIso(DateTime.subtract(yield* DateTime.now, { seconds: 1 }));
      NodeFS.writeFileSync(file("kill"), String(before.pid));
      edit((database) => {
        // The record of the send never lands, and the agent kills the server as the prompt arrives.
        database.exec(`CREATE TRIGGER no_record BEFORE INSERT
          ON orchestration_v2_projection_provider_turns
          BEGIN SELECT RAISE(ABORT, 'no record'); END`);
        database.prepare("UPDATE scheduled_tasks SET next_run_at = ?").run(justNow);
      });
      yield* until("the run", Effect.sync(prompts), (found) => found.length === 1);
      yield* Effect.promise(() => before.exited);
      edit((database) => database.exec("DROP TRIGGER no_record"));

      yield* startServer(home, port);
      const { client } = yield* connect(port);
      const bot = Option.getOrThrow(yield* Stream.runHead(client["bot.subscribe"]({}))).bots[0]!;
      const { runs, turnItems } = yield* until(
        "its end",
        client["orchestration.getThreadProjection"]({ threadId: bot.routines[0]!.threadId! }),
        (chat) => chat.runs.every(({ completedAt }) => completedAt !== null),
      );
      expect(prompts()).toHaveLength(1);
      expect(runs.map(({ status }) => status)).toEqual(["cancelled"]);
      expect(turnItems).toContainEqual(
        expect.objectContaining({ type: "system_notice", message: RESTART_UNKNOWN_SEND_NOTICE }),
      );
    }).pipe(Effect.scoped, Effect.provide(NetService.layer)),
);

it.live.runIf(unix)("a window whose server an agent started may not make a Bot", () =>
  Effect.gen(function* () {
    const { home, file } = yield* makeHome();
    const port = yield* freePort;
    yield* startServer(home, port, { CODEX_THREAD_ID: uuid() });
    const { client, createProject } = yield* connect(port);
    yield* createProject(projectId, file("project"));
    const refused = yield* Effect.flip(client["bot.action"](make("say-R1")));
    expect(refused).toMatchObject({ code: "not-a-person" });
    expect(Option.getOrThrow(yield* Stream.runHead(client["bot.subscribe"]({})))).toMatchObject({
      bots: [],
      mayDecide: false,
    });
  }).pipe(Effect.scoped, Effect.provide(NetService.layer)),
);

it.live.runIf(unix)("a routine of a Supervised Bot asks the person", () =>
  Effect.gen(function* () {
    const { home, file } = yield* makeHome();
    const port = yield* freePort;
    yield* startServer(home, port);
    const { client, createProject } = yield* connect(port);
    yield* createProject(projectId, file("project"));
    const { botId, routines } = (yield* client["bot.action"](make("say-R1 [approve]")))!;
    const tried = yield* client["bot.action"]({
      action: "try-routine",
      botId,
      taskId: routines[0]!.taskId,
    });
    yield* until(
      "its question",
      client["orchestration.getThreadProjection"]({ threadId: tried!.routines[0]!.threadId! }),
      ({ runtimeRequests }) => runtimeRequests.some(({ status }) => status === "pending"),
    );
  }).pipe(Effect.scoped, Effect.provide(NetService.layer)),
);

it.live.runIf(unix)("in the real server no other way leads into a Bot's chat or out of it", () =>
  Effect.gen(function* () {
    const { home, file } = yield* makeHome();
    const port = yield* freePort;
    yield* startServer(home, port);
    const { client, createProject, send } = yield* connect(port);
    yield* createProject(projectId, file("project"));
    const bot = (yield* client["bot.action"](make("say-R1")))!;
    const task = {
      title: "From outside",
      prompt: "say-T1",
      enabled: true,
      schedule: { type: "interval", everyMs: 3_600_000 },
      projectId,
      threadId: bot.homeThreadId,
      workspaceStrategy: { type: "root" },
      modelSelection: bot.agent,
      runtimeMode: "approval-required",
      interactionMode: "default",
    } as const;
    expect(yield* Effect.flip(client["scheduledTasks.upsert"](task))).toMatchObject({
      message: expect.stringContaining("Bot"),
    });
    expect(
      yield* Effect.flip(
        client["goal.start"]({
          threadId: bot.homeThreadId,
          text: "say-G1",
          checks: [],
          limits: { turns: 3, minutes: 30 },
          otherAgent: false,
        }),
      ),
    ).toMatchObject({ message: expect.stringContaining("Bot") });

    yield* send(bot.homeThreadId, "say-H1 [work]");
    yield* until(
      "its agent",
      Effect.sync(() => NodeFS.existsSync(file("prompts.servers"))),
      (found) => found,
    );
    const servers = decodeServers(NodeFS.readFileSync(file("prompts.servers"), "utf8"));
    const env = new Map(servers[0]!.env.map(({ name, value }) => [name, value]));
    const tools = yield* mcpToolSession({
      endpoint: env.get("T3_ACP_MCP_ENDPOINT")!,
      authorization: env.get("T3_ACP_MCP_AUTHORIZATION")!,
      clientName: "test",
    });
    const refused = {
      isError: true,
      content: [{ text: expect.stringContaining(STARTS_NO_RUNS) }],
    };
    const schedule = {
      prompt: "say-T2",
      schedule: { type: "interval", everyMs: 3_600_000 },
    };
    expect(yield* tools.call("schedule_task", schedule)).toMatchObject(refused);
    // Only the check of the tools stands before another computer.
    expect(
      yield* tools.call("schedule_task", { ...schedule, environmentId: "elsewhere" }),
    ).toMatchObject(refused);
  }).pipe(Effect.scoped, Effect.provide(NetService.layer)),
);
