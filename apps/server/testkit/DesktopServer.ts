// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch-in-effect, effecttsgo/global-json-in-effect -- Starts and stops the real server as the desktop app does.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  CommandId,
  MessageId,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import {
  DESKTOP_HANDOFF_HEADER,
  DESKTOP_SERVICE_ACTIVITY_PATH,
  type DesktopHandoffGap,
} from "@t3tools/contracts/desktopBootstrap";
import {
  ORCHESTRATION_PROTOCOL_HEADER,
  ORCHESTRATION_PROTOCOL_VERSION,
} from "@t3tools/contracts/environment";
import { WsRpcGroup } from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Socket from "effect/socket/Socket";

const bin = NodePath.join(import.meta.dirname, "../src/bin.ts");
const agent = NodePath.join(import.meta.dirname, "scriptedAcpAgent.mjs");
export const uuid = () => NodeCrypto.randomUUID();
const secret = uuid();

export const until = <A, E>(what: string, read: Effect.Effect<A, E>, done: (value: A) => boolean) =>
  read.pipe(
    Effect.repeat({ until: done, schedule: Schedule.spaced("100 millis") }),
    Effect.timeoutOrElse({
      duration: "30 seconds",
      orElse: () =>
        Effect.flatMap(read, (last) => Effect.die(`Not in time: ${what}. ${JSON.stringify(last)}`)),
    }),
  );

export const startServer = (home: string, port: number, more: Record<string, string> = {}) =>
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
            ...more,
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
      return { stop, exited, pid: server.pid! };
    }),
    ({ stop }) => Effect.promise(() => stop("SIGKILL")),
  );

export const connect = Effect.fn(function* (port: number) {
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
  // Server startup can finish while the provider's installation check is still running.
  yield* until(
    "the scripted agent",
    client["server.getConfig"]({}).pipe(
      Effect.map(({ providers }) => providers.find(({ instanceId }) => instanceId === "scripted")),
    ),
    (provider) => provider?.installed === true && provider.enabled,
  );
  const takeGap = (gap: DesktopHandoffGap) =>
    request(`${DESKTOP_SERVICE_ACTIVITY_PATH}?gap=${gap}`, {
      method: "POST",
      headers: { ...headers, [DESKTOP_HANDOFF_HEADER]: "update" },
    }).pipe(
      Effect.flatMap((response) =>
        response.status === 204 ? Effect.succeed("free") : Effect.promise(() => response.text()),
      ),
    );
  return {
    client,
    send: (
      threadId: ThreadId,
      text: string,
      dispatch: "start_immediately" | "queue_after_active" = "start_immediately",
    ) =>
      client["orchestration.dispatchCommand"]({
        type: "message.dispatch",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make(uuid()),
        threadId,
        messageId: MessageId.make(uuid()),
        text,
        attachments: [],
        dispatchMode: { type: dispatch },
        ...(dispatch === "queue_after_active"
          ? { explicitQueue: true as const }
          : { deliveryIntent: "auto" as const }),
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
    takeGap: takeGap("hold"),
    forceGap: takeGap("force"),
  };
});

/** An empty home whose one agent is scripted. It writes each prompt it gets to `prompts`. */
export const makeHome = Effect.fn(function* (settings: object = {}) {
  const home = yield* Effect.acquireRelease(
    Effect.sync(() => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "fox-update-gap-"))),
    (path) => Effect.sync(() => NodeFS.rmSync(path, { recursive: true, force: true })),
  );
  const file = (...path: string[]) => NodePath.join(home, ...path);
  for (const folder of ["userdata", "runtime", "project"]) NodeFS.mkdirSync(file(folder));
  NodeFS.writeFileSync(file("prompts"), "");
  // Use an adapter that supports Supervised mode. Generic ACP is Full access only.
  const executable = file("scripted-agent.mjs");
  NodeFS.copyFileSync(agent, executable);
  NodeFS.chmodSync(executable, 0o700);
  NodeFS.writeFileSync(
    file("userdata", "settings.json"),
    JSON.stringify({
      ...settings,
      providerInstances: {
        scripted: {
          driver: "kiro",
          enabled: true,
          config: {
            binaryPath: executable,
          },
        },
      },
    }),
  );
  return { home, file };
});
