// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch-in-effect -- Starts and stops the real server as the desktop app does.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import { describe, expect, it } from "@effect/vitest";
import { CommandId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  DESKTOP_HANDOFF_HEADER,
  DESKTOP_SERVICE_ACTIVITY_PATH,
  DESKTOP_UPDATE_RESTART_MARKER_FILE,
} from "@t3tools/contracts/desktopBootstrap";
import {
  ORCHESTRATION_PROTOCOL_HEADER,
  ORCHESTRATION_PROTOCOL_VERSION,
} from "@t3tools/contracts/environment";
import {
  type OrchestrationV2ThreadProjection,
  UPDATE_CLOSED_REQUEST_NOTICE,
  UPDATE_KEPT_QUESTION_NOTICE,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { WsRpcGroup } from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Socket from "effect/socket/Socket";

const bin = NodePath.join(import.meta.dirname, "bin.ts");
const agent = NodePath.join(import.meta.dirname, "../testkit/scriptedAcpAgent.mjs");
const uuid = () => NodeCrypto.randomUUID();
const secret = uuid();

const until = <A, E>(what: string, read: Effect.Effect<A, E>, done: (value: A) => boolean) =>
  read.pipe(
    // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- The server is another process and only answers when asked.
    Effect.repeat({ until: done, schedule: Schedule.spaced("100 millis") }),
    Effect.timeoutOrElse({
      duration: "30 seconds",
      orElse: () =>
        Effect.flatMap(read, (last) => Effect.die(`Not in time: ${what}. ${JSON.stringify(last)}`)),
    }),
  );

const startServer = (home: string, port: number) =>
  Effect.acquireRelease(
    Effect.promise(async () => {
      const server = NodeChildProcess.spawn(
        process.execPath,
        [bin, "start", "--bootstrap-fd", "3", "--log-level", "debug"],
        {
          cwd: home,
          env: {
            HOME: home,
            FOXDB_HOME: NodePath.join(home, "foxdb"),
            PATH: `${NodePath.dirname(process.execPath)}:/usr/bin:/bin`,
          },
          stdio: ["ignore", "pipe", "pipe", "pipe"],
        },
      );
      const exited = new Promise<void>((resolve) => server.once("exit", () => resolve()));
      (server.stdio[3] as NodeJS.WritableStream).end(
        JSON.stringify({
          mode: "desktop",
          noBrowser: true,
          port,
          t3Home: home,
          host: "127.0.0.1",
          desktopBootstrapToken: secret,
          tailscaleServeEnabled: false,
          tailscaleServePort: 443,
        }),
      );
      let output = "";
      await new Promise<void>((resolve, reject) => {
        const read = (data: Buffer) => {
          output += data.toString();
          if (output.includes("startup phase: complete")) resolve();
        };
        server.stdout!.on("data", read);
        server.stderr!.on("data", read);
        void exited.then(() => reject(new Error(`The server ended: ${output.slice(-4000)}`)));
      });
      const stop = (signal: "SIGTERM" | "SIGKILL") => {
        server.kill(signal);
        return exited;
      };
      return { stop };
    }),
    ({ stop }) => Effect.promise(() => stop("SIGKILL")),
  );

const connect = Effect.fn(function* (port: number) {
  const origin = `http://127.0.0.1:${port}`;
  const request = (path: string, init: RequestInit) =>
    Effect.promise(() => fetch(`${origin}${path}`, init));
  const json = (response: Response) =>
    Effect.promise(() => response.json() as Promise<Record<string, string>>);
  const { access_token } = yield* json(
    yield* request("/oauth/token", {
      method: "POST",
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
        subject_token: secret,
        subject_token_type: "urn:t3:params:oauth:token-type:environment-bootstrap",
        requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
      }),
    }),
  );
  const headers = {
    Authorization: `Bearer ${access_token}`,
    "Content-Type": "application/json",
    [ORCHESTRATION_PROTOCOL_HEADER]: String(ORCHESTRATION_PROTOCOL_VERSION),
  };
  const { ticket } = yield* json(
    yield* request("/api/auth/websocket-ticket", { method: "POST", headers }),
  );
  const socket = yield* Layer.build(
    RpcClient.layerProtocolSocket().pipe(
      Layer.provide(
        Socket.layerWebSocket(
          `ws://127.0.0.1:${port}/ws?orchestrationProtocol=${ORCHESTRATION_PROTOCOL_VERSION}&wsTicket=${encodeURIComponent(ticket!)}`,
        ).pipe(Layer.provide(Socket.layerWebSocketConstructorGlobal)),
      ),
      Layer.provide(RpcSerialization.layerJson),
    ),
  );
  const client = yield* RpcClient.make(WsRpcGroup).pipe(Effect.provide(socket));
  return {
    client,
    send: (threadId: ThreadId, text: string) =>
      client["orchestration.dispatchCommand"]({
        type: "message.dispatch",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make(uuid()),
        threadId,
        messageId: MessageId.make(uuid()),
        text,
        attachments: [],
        deliveryIntent: "auto",
        dispatchMode: { type: "start_immediately" },
      }),
    createProject: (projectId: ProjectId, workspaceRoot: string) =>
      request("/api/projects/mutate", {
        method: "POST",
        headers,
        body: JSON.stringify({
          type: "project.create",
          commandId: uuid(),
          projectId,
          title: "Project",
          workspaceRoot,
        }),
      }),
    takeGap: request(`${DESKTOP_SERVICE_ACTIVITY_PATH}?gap=hold`, {
      method: "POST",
      headers: { ...headers, [DESKTOP_HANDOFF_HEADER]: "update" },
    }).pipe(
      Effect.flatMap((response) =>
        response.status === 204 ? Effect.succeed("free") : Effect.promise(() => response.text()),
      ),
    ),
  };
});

const statuses = ({ runs }: OrchestrationV2ThreadProjection) => runs.map((run) => run.status);

// Windows has no clean stop signal, and the promise is the same there.
const signals =
  HostProcess.Platform.defaultValue() === "win32" ? [] : (["SIGTERM", "SIGKILL"] as const);
describe.concurrent("an update in the gap between turns", () => {
  it.live.each(signals)(
    "loses no message and sends none twice when an update stops the server with %s",
    (signal) =>
      Effect.gen(function* () {
        const home = yield* Effect.acquireRelease(
          Effect.sync(() => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "fox-update-gap-"))),
          (path) => Effect.sync(() => NodeFS.rmSync(path, { recursive: true, force: true })),
        );
        const file = (...path: string[]) => NodePath.join(home, ...path);
        for (const folder of ["userdata", "runtime", "project"]) NodeFS.mkdirSync(file(folder));
        NodeFS.writeFileSync(file("prompts"), "");
        NodeFS.writeFileSync(
          file("userdata", "settings.json"),
          JSON.stringify({
            providerInstances: {
              scripted: {
                driver: "acpRegistry",
                config: {
                  source: "local",
                  commandPath: process.execPath,
                  commandArgs: [agent, file("prompts"), file("release")],
                },
              },
            },
          }),
        );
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
        for (const [name, request, line] of [
          ["D", signal === "SIGTERM" ? "cancelled" : "expired", UPDATE_CLOSED_REQUEST_NOTICE],
          ["E", "pending", UPDATE_KEPT_QUESTION_NOTICE],
        ] as const) {
          const value = yield* chat(name);
          expect(statuses(value)).toEqual(["cancelled"]);
          expect(value.runtimeRequests.map(({ status }) => status)).toEqual([request]);
          expect(
            value.turnItems.flatMap((item) =>
              item.type === "system_notice" ? [item.message] : [],
            ),
          ).toEqual([line]);
        }
      }).pipe(Effect.scoped, Effect.provide(NetService.layer)),
  );
});
