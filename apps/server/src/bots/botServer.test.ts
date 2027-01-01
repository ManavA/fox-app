// oxlint-disable effecttsgo/node-builtin-import -- Starts and stops the real server as the desktop app does.
import * as NodeFS from "node:fs";
import * as NodeSqlite from "node:sqlite";

import { expect, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { Bot, BotAction } from "@t3tools/contracts/bots";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import { connect, makeHome, startServer, until, uuid } from "../../testkit/DesktopServer.ts";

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
