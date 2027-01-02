// oxlint-disable effecttsgo/node-builtin-import -- Starts and stops the real server as the desktop app does.
import * as NodeFS from "node:fs";

import { describe, expect, it } from "@effect/vitest";
import { CommandId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  DESKTOP_UPDATE_RESTART_MARKER_FILE,
  STOPPED_WORK_FILE,
} from "@t3tools/contracts/desktopBootstrap";
import {
  type OrchestrationV2ThreadProjection,
  UPDATE_CONTINUED_SUMMARY,
  UPDATE_CLOSED_REQUEST_NOTICE,
  UPDATE_KEPT_QUESTION_NOTICE,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import * as Effect from "effect/Effect";

import { connect, makeHome, startServer, until, uuid } from "../testkit/DesktopServer.ts";

const statuses = ({ runs }: OrchestrationV2ThreadProjection) => runs.map((run) => run.status);

const ACTIVE = new Set(["queued", "preparing", "starting", "running", "waiting"]);

// Windows has no clean stop signal, and the promise is the same there.
const signals =
  HostProcess.Platform.defaultValue() === "win32" ? [] : (["SIGTERM", "SIGKILL"] as const);
describe.concurrent("work that the person stopped with Fox", () => {
  it.live.each(signals)(
    "does not go on by itself after %s, and the next restart is normal",
    (signal) =>
      Effect.gen(function* () {
        const { home, file } = yield* makeHome();
        const port = yield* Effect.flatMap(NetService.NetService, (net) =>
          net.reserveLoopbackPort("127.0.0.1"),
        );
        const projectId = ProjectId.make(uuid());
        const threadId = ThreadId.make(uuid());
        const launch = (
          client: Effect.Success<ReturnType<typeof connect>>["client"],
          id: ThreadId,
          text: string,
        ) =>
          client["orchestration.launchThread"]({
            commandId: CommandId.make(uuid()),
            threadId: id,
            projectId,
            title: "Chat",
            modelSelection: { instanceId: ProviderInstanceId.make("scripted"), model: "default" },
            runtimeMode: "approval-required",
            interactionMode: "default",
            workspaceStrategy: { type: "root" },
            initialMessage: { text, attachments: [] },
          });
        const before = yield* startServer(home, port);
        yield* Effect.gen(function* () {
          const { client, createProject, send } = yield* connect(port);
          const chat = client["orchestration.getThreadProjection"]({ threadId });
          yield* createProject(projectId, file("project"));
          yield* launch(client, threadId, "say-A1 [work]");
          yield* until("the turn works", chat, (value) => statuses(value)[0] === "running");
          yield* send(threadId, "say-A2", "queue_after_active");
        }).pipe(Effect.scoped);
        NodeFS.writeFileSync(file("userdata", STOPPED_WORK_FILE), "");
        yield* Effect.promise(() => before.stop(signal));

        const second = yield* startServer(home, port);
        const other = ThreadId.make(uuid());
        yield* Effect.gen(function* () {
          const { client } = yield* connect(port);
          // A chat that went on would have been first.
          yield* launch(client, other, "say-B1 [work]");
          yield* until(
            "another chat works",
            client["orchestration.getThreadProjection"]({ threadId: other }),
            (value) => statuses(value)[0] === "running",
          );
          const stopped = yield* client["orchestration.getThreadProjection"]({ threadId });
          const [first, next] = stopped.runs;
          // An agent that ends its turn too late is cut off.
          expect(signal === "SIGTERM" ? ["interrupted", "cancelled"] : ["cancelled"]).toContain(
            first?.status,
          );
          expect([next?.status, next?.queueHeld, stopped.runs.length]).toEqual(["queued", true, 2]);
          expect(stopped.turnItems.some(({ type }) => type === "run_interrupt_request")).toBe(
            signal === "SIGTERM",
          );
          expect(NodeFS.existsSync(file("userdata", STOPPED_WORK_FILE))).toBe(false);
        }).pipe(Effect.scoped);
        yield* Effect.promise(() => second.stop("SIGTERM"));

        yield* startServer(home, port);
        const { client } = yield* connect(port);
        yield* until(
          "the other chat goes on",
          client["orchestration.getThreadProjection"]({ threadId: other }),
          (value) => value.runs.length === 2 && statuses(value)[1] === "completed",
        );
        expect(
          NodeFS.readFileSync(file("prompts"), "utf8").match(
            /say-\w\d|Continue where you left off/g,
          ),
        ).toEqual(["say-A1", "say-B1", "Continue where you left off"]);
      }).pipe(Effect.scoped, Effect.provide(NetService.layer)),
  );
});

describe.concurrent("an update in the gap between turns", () => {
  it.live.each(signals)(
    "loses no message and sends none twice when an update stops the server with %s",
    (signal) =>
      Effect.gen(function* () {
        const { home, file } = yield* makeHome();
        const prompts = (chat: string) =>
          NodeFS.readFileSync(file("prompts"), "utf8").match(new RegExp(`say-${chat}\\d`, "g")) ??
          [];
        const port = yield* Effect.flatMap(NetService.NetService, (net) =>
          net.reserveLoopbackPort("127.0.0.1"),
        );
        const projectId = ProjectId.make(uuid());
        const threads = {
          A: ThreadId.make(uuid()),
          B: ThreadId.make(uuid()),
          C: ThreadId.make(uuid()),
          D: ThreadId.make(uuid()),
          E: ThreadId.make(uuid()),
        };

        const before = yield* startServer(home, port);
        yield* Effect.gen(function* () {
          const { client, createProject, send, takeGap } = yield* connect(port);
          const chat = (name: keyof typeof threads) =>
            client["orchestration.getThreadProjection"]({ threadId: threads[name] });
          yield* createProject(projectId, file("project"));
          for (const [name, text] of [
            ["A", "say-A1 [work]"],
            ["B", "say-B1"],
            ["C", "say-C1"],
            ["D", "say-D1 [approve]"],
            ["E", "say-E1 [ask]"],
          ] as const)
            yield* client["orchestration.launchThread"]({
              commandId: CommandId.make(uuid()),
              threadId: threads[name],
              projectId,
              title: `Chat ${name}`,
              modelSelection: { instanceId: ProviderInstanceId.make("scripted"), model: "default" },
              runtimeMode: "approval-required",
              interactionMode: "default",
              workspaceStrategy: { type: "root" },
              initialMessage: { text, attachments: [] },
            });
          yield* until("A works", chat("A"), (value) => statuses(value)[0] === "running");
          yield* until("B is done", chat("B"), (value) => statuses(value)[0] === "completed");
          yield* until("C is done", chat("C"), (value) => statuses(value)[0] === "completed");
          for (const name of ["D", "E"] as const)
            yield* until(`${name} asks`, chat(name), ({ runtimeRequests }) =>
              runtimeRequests.some((request) => request.status === "pending"),
            );

          expect(JSON.parse(yield* takeGap)).toMatchObject({ blockers: [{ title: "Chat A" }] });
          yield* send(threads.B, "say-B2");
          yield* send(threads.C, "say-C2");
          yield* send(threads.B, "say-B3");
          expect(statuses(yield* chat("B"))).toEqual(["completed", "queued", "queued"]);
          expect(statuses(yield* chat("C"))).toEqual(["completed", "queued"]);
          NodeFS.writeFileSync(file("release"), "");
          yield* until("the gap", takeGap, (answer) => answer === "free");
        }).pipe(Effect.scoped);
        expect([prompts("B"), prompts("C")]).toEqual([["say-B1"], ["say-C1"]]);
        NodeFS.writeFileSync(file("runtime", DESKTOP_UPDATE_RESTART_MARKER_FILE), "");
        yield* Effect.promise(() => before.stop(signal));

        yield* startServer(home, port);
        const { client, send } = yield* connect(port);
        const chat = (name: keyof typeof threads) =>
          client["orchestration.getThreadProjection"]({ threadId: threads[name] });
        const allDone = (value: OrchestrationV2ThreadProjection) =>
          statuses(value).every((status) => status === "completed");
        yield* until("B goes on", chat("B"), allDone);
        yield* until("C goes on", chat("C"), allDone);
        // A late second copy would come before these.
        yield* send(threads.B, "say-B4");
        yield* send(threads.C, "say-C3");
        const b = yield* until("B4", chat("B"), (value) => value.runs.length > 3 && allDone(value));
        const c = yield* until("C3", chat("C"), (value) => value.runs.length > 2 && allDone(value));
        const said = (value: OrchestrationV2ThreadProjection) =>
          value.messages.flatMap(({ role, text }) => (role === "user" ? [text] : []));
        expect([said(b), said(c)]).toEqual([
          ["say-B1", "say-B2", "say-B3", "say-B4"],
          ["say-C1", "say-C2", "say-C3"],
        ]);
        expect((["A", "B", "C", "D", "E"] as const).map(prompts)).toEqual([
          ["say-A1"],
          ["say-B1", "say-B2", "say-B3", "say-B4"],
          ["say-C1", "say-C2", "say-C3"],
          ["say-D1"],
          ["say-E1"],
        ]);
        expect(statuses(yield* chat("A"))).toEqual(["completed"]);
        for (const [name, run, request, line] of [
          [
            "D",
            "failed",
            signal === "SIGTERM" ? "cancelled" : "expired",
            UPDATE_CLOSED_REQUEST_NOTICE,
          ],
          ["E", "cancelled", "pending", UPDATE_KEPT_QUESTION_NOTICE],
        ] as const) {
          const value = yield* chat(name);
          expect(statuses(value)).toEqual([run]);
          expect(value.runtimeRequests.map(({ status }) => status)).toEqual([request]);
          expect(
            value.turnItems.flatMap((item) =>
              item.type === "system_notice" ? [item.message] : [],
            ),
          ).toEqual([line]);
        }
      }).pipe(Effect.scoped, Effect.provide(NetService.layer)),
  );

  it.live.each(signals)(
    "goes on with a turn that a mandatory update ended with %s, and then with its queue",
    (signal) =>
      Effect.gen(function* () {
        const { home, file } = yield* makeHome();
        const port = yield* Effect.flatMap(NetService.NetService, (net) =>
          net.reserveLoopbackPort("127.0.0.1"),
        );
        const projectId = ProjectId.make(uuid());
        const threadId = ThreadId.make(uuid());
        const before = yield* startServer(home, port);
        yield* Effect.gen(function* () {
          const { client, createProject, send, forceGap } = yield* connect(port);
          const chat = client["orchestration.getThreadProjection"]({ threadId });
          yield* createProject(projectId, file("project"));
          yield* client["orchestration.launchThread"]({
            commandId: CommandId.make(uuid()),
            threadId,
            projectId,
            title: "Chat",
            modelSelection: { instanceId: ProviderInstanceId.make("scripted"), model: "default" },
            runtimeMode: "approval-required",
            interactionMode: "default",
            workspaceStrategy: { type: "root" },
            initialMessage: { text: "say-A1 [work]", attachments: [] },
          });
          yield* until("the turn works", chat, (value) => statuses(value)[0] === "running");
          yield* send(threadId, "say-A2", "queue_after_active");
          expect(yield* forceGap).toBe("free");
        }).pipe(Effect.scoped);
        NodeFS.writeFileSync(file("runtime", DESKTOP_UPDATE_RESTART_MARKER_FILE), "");
        yield* Effect.promise(() => before.stop(signal));

        yield* startServer(home, port);
        const { client } = yield* connect(port);
        const after = yield* until(
          "the chat goes on",
          client["orchestration.getThreadProjection"]({ threadId }),
          (value) =>
            value.runs.length === 3 && !statuses(value).some((status) => ACTIVE.has(status)),
        );
        expect([...statuses(after)].sort()).toEqual(["cancelled", "completed", "completed"]);
        expect(
          after.turnItems.flatMap((item) => (item.type === "notification" ? [item.summary] : [])),
        ).toEqual([UPDATE_CONTINUED_SUMMARY]);
        const prompts = NodeFS.readFileSync(file("prompts"), "utf8");
        expect(prompts.match(/say-A\d|Continue where you left off/g)).toEqual([
          "say-A1",
          "Continue where you left off",
          "say-A2",
        ]);
      }).pipe(Effect.scoped, Effect.provide(NetService.layer)),
  );
});
