import * as NodeCryptoLayer from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  EnvironmentId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  RpcClientId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { MilestoneId, type MilestoneEvent } from "@t3tools/contracts/milestones";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2DomainEvent,
} from "@t3tools/contracts/orchestrationV2";
import type { PhoneAlertOptions } from "@t3tools/contracts/phoneAlerts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- plays the phone, which decrypts what Fox sent.
import * as NodeCrypto from "node:crypto";

import {
  makeMessage,
  makeNode,
  makeRun,
  makeThread,
  makeTurnItem,
  messageUpdatedEvent,
  nodeUpdatedEvent,
  runEvent,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import * as SessionStore from "../auth/SessionStore.ts";
import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as HostPowerMonitor from "../background/HostPowerMonitor.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as MilestoneHub from "../milestones/MilestoneHub.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as EventStore from "../orchestration-v2/EventStore.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as PhoneAddress from "./PhoneAddress.ts";
import * as PhoneAlerts from "./PhoneAlerts.ts";

const CHAT = ThreadId.make("thread-chat");
const TEXTS = {
  completed: "Finished",
  failed: "Failed",
  limited: "Usage limit reached",
  input: "Needs an answer",
  approval: "Needs your approval",
  guest: "Guest request",
  test: "It works",
};
const OPTIONS: PhoneAlertOptions = {
  chats: "all",
  onlyWhenNeeded: false,
  showContents: false,
  quietHours: null,
};

function makePhone(endpoint = "https://web.push.apple.com/phone") {
  const ecdh = NodeCrypto.createECDH("prime256v1");
  const p256dh = ecdh.generateKeys("base64url");
  const auth = NodeCrypto.randomBytes(16);
  return {
    subscription: { endpoint, keys: { p256dh, auth: auth.toString("base64url") } },
    /** RFC 8291 from the receiving side. */
    open(body: Uint8Array) {
      const salt = body.subarray(0, 16);
      const senderKey = body.subarray(21, 86);
      const derive = (secret: Uint8Array, from: Uint8Array, info: Uint8Array, length: number) =>
        new Uint8Array(NodeCrypto.hkdfSync("sha256", secret, from, info, length));
      const secret = derive(
        ecdh.computeSecret(senderKey),
        auth,
        Buffer.concat([Buffer.from("WebPush: info\0"), ecdh.getPublicKey(), senderKey]),
        32,
      );
      const decipher = NodeCrypto.createDecipheriv(
        "aes-128-gcm",
        derive(secret, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16),
        derive(secret, salt, Buffer.from("Content-Encoding: nonce\0"), 12),
      );
      decipher.setAuthTag(body.subarray(-16));
      const text = Buffer.concat([decipher.update(body.subarray(86, -16)), decipher.final()]);
      return JSON.parse(text.subarray(0, -1).toString()) as Record<string, string>;
    },
  };
}

const envelope = (id: string) => ({
  id: MilestoneId.make(id),
  occurredAt: "2026-01-01T00:00:00.000Z",
  projectId: ProjectId.make("project"),
  threadId: CHAT,
  parentThreadId: null,
  actor: { type: "agent" as const },
  isSubagentChild: false,
});
const settled = (
  outcome: "completed" | "interrupted" | "failed" = "completed",
  threadId = CHAT,
): MilestoneEvent => ({
  ...envelope(`settled:${outcome}`),
  type: "thread.run_settled",
  threadId,
  isSubagentChild: threadId !== CHAT,
  runId: RunId.make(`run:${threadId}`),
  outcome,
});
const REQUEST = RuntimeRequestId.make("request");
const asks = (threadId = CHAT, requestId = REQUEST): MilestoneEvent => ({
  ...envelope("asks"),
  type: "thread.needs_input",
  threadId,
  isSubagentChild: threadId !== CHAT,
  requestId,
  kind: "approval",
});

const RUN = {
  ...envelope("workflow"),
  threadId: null,
  projectId: null,
  workflowRunId: "run-7",
  workflow: "watch-page",
  runTitle: "Shoes: $45.00",
  parentWorkflowRunId: null,
};
const workflowAsks = (
  event: { kind?: string; isSubagentChild?: boolean } = {},
): MilestoneEvent => ({
  ...RUN,
  ...event,
  type: "workflow.needs_input",
  step: "found 2",
  question: "Shoes is $45.00 now, below 50.",
});

/** A computer without the desktop app, which tells the server about power. */
const layerUnknownPower = Layer.succeed(HostPowerMonitor.HostPowerMonitor, {
  snapshot: DateTime.now.pipe(
    Effect.map((updatedAt) => ({
      source: "unknown" as const,
      idle: "unknown" as const,
      idleSeconds: null,
      locked: "unknown" as const,
      suspended: false,
      onBattery: "unknown" as const,
      lowPowerMode: "unknown" as const,
      thermalState: "unknown" as const,
      stale: true,
      updatedAt,
    })),
  ),
  report: () => Effect.void,
  streamChanges: Stream.never,
});

const setup = () => {
  /** The network to the push service. */
  const pushService = { status: 201, sent: [] as Array<Uint8Array> };
  const layerDatabase = SqlitePersistence.layerMemory;
  const layer = PhoneAlerts.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        MilestoneHub.layer,
        SessionStore.layer,
        BackgroundPolicy.layer,
        EventSink.layer,
      ),
    ),
    Layer.provide(Layer.merge(ProjectionStore.layer, EventStore.layer)),
    Layer.provideMerge(layerDatabase),
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(PhoneAddress.PhoneAddress, {
          resolve: Effect.succeed({
            state: "ready" as const,
            url: "https://fox.example.ts.net/",
          }),
          signIn: Stream.empty,
        }),
        Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.make((request) =>
            Effect.sync(() => {
              if (request.body._tag === "Uint8Array") pushService.sent.push(request.body.body);
              return HttpClientResponse.fromWeb(
                request,
                new Response(null, { status: pushService.status }),
              );
            }),
          ),
        ),
      ),
    ),
    Layer.provide(
      Layer.mergeAll(layerUnknownPower, ServerEnvironment.layer).pipe(
        Layer.provideMerge(Layer.merge(ServerSettings.layerTest(), ServerSecretStore.layer)),
      ),
    ),
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "fox-phone-alerts-" })),
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCryptoLayer.layer)),
  );
  return { pushService, layer };
};

/** Writes what the orchestrator would have written before the milestone. */
const store = Effect.fnUntraced(function* (...events: ReadonlyArray<OrchestrationV2DomainEvent>) {
  yield* (yield* EventSink.EventSinkV2).write({ events });
});

/** A chat whose only turn has just answered. */
const finishedChat = Effect.fnUntraced(function* (
  threadId: ThreadId,
  overrides: Partial<OrchestrationV2AppThread> = {},
) {
  const now = yield* DateTime.now;
  const thread = makeThread(threadId, now, overrides);
  yield* store(
    threadCreatedEvent(`created:${threadId}`, thread),
    runEvent(
      `run:${threadId}`,
      "run.created",
      makeRun(threadId, RunId.make(`run:${threadId}`), now),
    ),
    messageUpdatedEvent(
      `answer:${threadId}`,
      makeMessage(threadId, MessageId.make(`answer:${threadId}`), now, {
        runId: RunId.make(`run:${threadId}`),
        text: "The login page\n\nworks again.",
      }),
    ),
  );
  return thread;
});

const approval = Effect.fnUntraced(function* (
  threadId: ThreadId,
  status: "pending" | "resolved",
  requestId = REQUEST,
  prompt = "Run npm publish?",
) {
  const now = yield* DateTime.now;
  const key = `${threadId}:${requestId}`;
  const node = makeNode(threadId, NodeId.make(`node:${key}`), now);
  yield* store(
    nodeUpdatedEvent(`node:${key}:${status}`, node),
    {
      id: EventId.make(`request:${key}:${status}`),
      type: "runtime-request.updated",
      threadId,
      occurredAt: now,
      payload: {
        id: requestId,
        nodeId: node.id,
        providerTurnId: null,
        nativeRequestRef: null,
        kind: "command",
        status,
        responseCapability: { type: "message" },
        createdAt: now,
        resolvedAt: status === "pending" ? null : now,
      },
    },
    turnItemUpdatedEvent(
      `item:${key}:${status}`,
      makeTurnItem(threadId, TurnItemId.make(`item:${key}`), now, {
        type: "approval_request",
        nodeId: node.id,
        requestId,
        requestKind: "command",
        prompt,
      }),
    ),
  );
});

/** A phone that signed in and turned alerts on. */
const joinPhone = Effect.gen(function* () {
  const alerts = yield* PhoneAlerts.PhoneAlerts;
  const { sessionId } = yield* (yield* SessionStore.SessionStore).issue({ subject: "phone" });
  const phone = makePhone();
  const caller = { sessionId, managesDevices: false };
  const input = { subscription: phone.subscription, texts: TEXTS };
  const { id } = yield* alerts.turnOn(sessionId, input);
  const listed = alerts.status(caller).pipe(Effect.map((status) => status.phones));
  return { alerts, caller, id: id!, input, listed, open: phone.open, sessionId };
});

/** Lets the settle delay pass, and returns what the phone then shows. */
const tell = Effect.fnUntraced(function* (event: MilestoneEvent) {
  const alerts = yield* PhoneAlerts.PhoneAlerts;
  const fiber = yield* Effect.forkChild(alerts.handle(event), { startImmediately: true });
  yield* TestClock.adjust("5 seconds");
  yield* Fiber.join(fiber);
});

describe("PhoneAlerts", () => {
  it.effect("tells a phone once a chat finishes, with its title and state only", () => {
    const { pushService, layer } = setup();
    return Effect.gen(function* () {
      yield* finishedChat(CHAT, { title: "Fix the login page" });
      yield* tell(settled());
      assert.lengthOf(pushService.sent, 0, "no phone yet");

      const { alerts, open } = yield* joinPhone;
      yield* tell(settled());
      assert.lengthOf(pushService.sent, 1);
      const { url, ...message } = open(pushService.sent[0]!);
      assert.deepEqual(message, { title: "Fix the login page", body: "Finished", tag: CHAT });
      assert.match(url!, /^\/[\w-]+\/thread-chat$/);

      yield* alerts.setOptions({ ...OPTIONS, showContents: true });
      yield* tell(settled());
      assert.strictEqual(open(pushService.sent[1]!).body, "Finished\nThe login page works again.");
    }).pipe(Effect.provide(layer));
  });

  it.effect("tells that a chat finished while its goal waits for the computer", () => {
    const { pushService, layer } = setup();
    return Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* finishedChat(CHAT);
      const { alerts } = yield* joinPhone;
      yield* sql`INSERT INTO fox_goals (goal_id, thread_id, project_id, open, updated_at, goal_json)
        VALUES ('goal', ${CHAT}, 'project', 1, '2026-01-01T00:00:00.000Z',
          '{"goal":{"status":"working","held":false}}')`;
      const waiting = yield* Effect.forkChild(alerts.handle(settled()), {
        startImmediately: true,
      });
      yield* TestClock.adjust("20 seconds");
      assert.lengthOf(pushService.sent, 0, "Fox goes on with the goal");

      yield* sql`UPDATE fox_goals SET goal_json = json_set(goal_json, '$.goal.held', json('true'))`;
      yield* TestClock.adjust("5 seconds");
      assert.lengthOf(pushService.sent, 1);
      yield* Fiber.join(waiting);
    }).pipe(Effect.provide(layer));
  });

  it.effect("tells of a watched page and of every workflow question, and opens the run", () => {
    const { pushService, layer } = setup();
    return Effect.gen(function* () {
      const { alerts, open, sessionId, input } = yield* joinPhone;
      yield* tell(workflowAsks({ kind: "found" }));
      const first = open(pushService.sent[0]!);
      assert.match(first.url!, /^\/workflows\?env=[\w-]+&run=run-7$/);
      assert.strictEqual(first.title, "Shoes: $45.00");
      assert.strictEqual(first.body, "Needs an answer", "a phone from before watches");

      yield* alerts.turnOn(sessionId, {
        ...input,
        texts: { ...TEXTS, watch: "A page you watch changed" },
      });
      yield* alerts.setOptions({ ...OPTIONS, showContents: true, onlyWhenNeeded: true });
      yield* tell(workflowAsks({ kind: "found" }));
      assert.strictEqual(
        open(pushService.sent[1]!).body,
        "A page you watch changed\nShoes is $45.00 now, below 50.",
      );
      yield* tell(workflowAsks({ isSubagentChild: true }));
      assert.match(open(pushService.sent[2]!).body!, /^Needs an answer/);
    }).pipe(Effect.provide(layer));
  });

  it.effect("stays silent about a workflow the person just answered, and in quiet hours", () => {
    const { pushService, layer } = setup();
    return Effect.gen(function* () {
      const { alerts } = yield* joinPhone;
      const answered = yield* Effect.forkChild(
        alerts.handle({
          ...RUN,
          type: "workflow.input_resolved",
          step: "found 2",
          resolution: "answered",
        }),
        { startImmediately: true },
      );
      const ended: MilestoneEvent = {
        ...RUN,
        type: "workflow.run_ended",
        outcome: "stopped",
        detail: "You stopped it.",
      };
      const asking = yield* Effect.forkChild(alerts.handle(workflowAsks()), {
        startImmediately: true,
      });
      yield* tell(ended);
      yield* Fiber.join(asking);
      assert.lengthOf(pushService.sent, 0);
      yield* TestClock.adjust("5 seconds");
      yield* Fiber.join(answered);
      yield* tell(ended);
      assert.lengthOf(pushService.sent, 1, "it ended without an answer");
      yield* alerts.setOptions({
        ...OPTIONS,
        quietHours: { start: "00:00", end: "23:59", timeZone: "UTC" },
      });
      yield* tell(workflowAsks());
      assert.lengthOf(pushService.sent, 1);
    }).pipe(Effect.provide(layer));
  });

  it.effect("takes an answered question back from a phone", () => {
    const { pushService, layer } = setup();
    return Effect.gen(function* () {
      const { alerts, open, sessionId, input } = yield* joinPhone;
      yield* finishedChat(CHAT, { title: "Fix the login page" });
      const resolved: MilestoneEvent = {
        ...envelope("resolved"),
        type: "thread.input_resolved",
        requestId: REQUEST,
        kind: "approval",
        resolution: "resolved",
      };
      yield* approval(CHAT, "pending");
      yield* tell(asks());
      yield* alerts.handle(resolved);
      assert.lengthOf(pushService.sent, 1, "a phone from before has no words for it");

      yield* alerts.turnOn(sessionId, { ...input, texts: { ...TEXTS, answered: "Answered" } });
      yield* tell(asks());
      yield* alerts.handle(resolved);
      assert.lengthOf(pushService.sent, 3);
      assert.notProperty(open(pushService.sent[1]!), "receipt", "also when it arrived");
      const { url: _url, ...message } = open(pushService.sent[2]!);
      assert.deepEqual(message as object, {
        title: "Fix the login page",
        body: "Answered",
        tag: CHAT,
        quiet: true,
      });
      yield* alerts.handle(resolved);
      assert.lengthOf(pushService.sent, 3, "once is enough");

      const policy = yield* BackgroundPolicy.BackgroundPolicy;
      yield* tell(asks());
      yield* policy.reportClientActivity(sessionId, RpcClientId.make(1), {
        clientId: "phone",
        clientKind: "web",
        visible: true,
        focused: true,
        recentlyInteracted: true,
        scopes: [{ type: "thread", threadId: CHAT }],
        observedAt: yield* DateTime.now,
      });
      yield* alerts.handle(resolved);
      assert.lengthOf(pushService.sent, 4, "the person answered on that phone");

      yield* tell(workflowAsks());
      yield* Effect.forkChild(
        alerts.handle({
          ...RUN,
          type: "workflow.input_resolved",
          step: "found 2",
          resolution: "answered",
        }),
        { startImmediately: true },
      );
      assert.strictEqual(open(pushService.sent[5]!).body, "Answered");
    }).pipe(Effect.provide(layer));
  });

  it.effect("keeps asking while another question of the same chat is open", () => {
    const { pushService, layer } = setup();
    return Effect.gen(function* () {
      const { alerts, open, sessionId, input } = yield* joinPhone;
      yield* alerts.turnOn(sessionId, { ...input, texts: { ...TEXTS, answered: "Answered" } });
      yield* alerts.setOptions({ ...OPTIONS, showContents: true });
      const first = RuntimeRequestId.make("request:first");
      const second = RuntimeRequestId.make("request:second");
      yield* finishedChat(CHAT, { title: "Fix the login page" });
      yield* approval(CHAT, "pending", first, "Run npm publish?");
      yield* approval(CHAT, "pending", second, "Delete the branch?");
      const resolved = (requestId: RuntimeRequestId): MilestoneEvent => ({
        ...envelope(`resolved:${requestId}`),
        type: "thread.input_resolved",
        requestId,
        kind: "approval",
        resolution: "resolved",
      });
      const last = () => open(pushService.sent.at(-1)!);

      yield* tell(asks(CHAT, first));
      yield* tell(asks(CHAT, second));
      yield* alerts.handle(resolved(first));
      assert.lengthOf(pushService.sent, 2, "the phone shows the one that is still open");

      yield* tell(asks(CHAT, first));
      yield* alerts.handle(resolved(first));
      assert.lengthOf(pushService.sent, 4);
      assert.include(last().body, "Delete the branch?");
      assert.isTrue((last() as { quiet?: unknown }).quiet);
      yield* alerts.handle(resolved(second));
      assert.strictEqual(last().body, "Answered");
    }).pipe(Effect.provide(layer));
  });

  it.effect("stays silent when the news is over, muted, or on screen", () => {
    const { pushService, layer } = setup();
    return Effect.gen(function* () {
      const thread = yield* finishedChat(CHAT);
      const { alerts, sessionId } = yield* joinPhone;
      const now = yield* DateTime.now;
      const silent = Effect.fnUntraced(function* (why: string, event: MilestoneEvent) {
        yield* tell(event);
        assert.lengthOf(pushService.sent, 0, why);
        yield* alerts.setOptions(OPTIONS);
      });
      let changes = 0;
      const change = (
        type:
          | "thread.archived"
          | "thread.snoozed"
          | "thread.unarchived"
          | "thread.unsnoozed"
          | "thread.metadata-updated",
        payload: Partial<OrchestrationV2AppThread> = {},
      ) =>
        store({
          id: EventId.make(`change:${++changes}`),
          type,
          threadId: CHAT,
          occurredAt: now,
          payload: { ...thread, ...payload },
        });

      yield* silent("the person stopped it", settled("interrupted"));
      yield* approval(CHAT, "resolved");
      yield* silent("the approval was answered", asks());
      yield* change("thread.archived", { archivedAt: now });
      yield* silent("the chat is archived", settled());
      yield* change("thread.unarchived");
      yield* change("thread.snoozed", {
        snoozedAt: now,
        snoozedUntil: DateTime.add(now, { hours: 1 }),
      });
      yield* silent("the chat is snoozed", settled());
      yield* change("thread.unsnoozed");
      yield* change("thread.metadata-updated", { muted: true });
      yield* silent("the chat is muted", settled());
      const worker = ThreadId.make("thread-worker");
      yield* finishedChat(worker, {
        delegatedFrom: { environmentId: EnvironmentId.make("here"), threadId: CHAT, title: "Chat" },
      });
      yield* silent("the chat that gave it the work is muted", {
        ...settled("completed", worker),
        isSubagentChild: false,
      });
      yield* change("thread.metadata-updated");
      yield* alerts.setOptions({ ...OPTIONS, onlyWhenNeeded: true });
      yield* silent("only what needs the person", settled());
      yield* alerts.setOptions({ ...OPTIONS, chats: "pinned" });
      yield* silent("only pinned chats", settled());
      yield* alerts.setOptions({
        ...OPTIONS,
        quietHours: { start: "00:00", end: "23:59", timeZone: "UTC" },
      });
      yield* silent("quiet hours", settled());

      const policy = yield* BackgroundPolicy.BackgroundPolicy;
      const look = (recentlyInteracted: boolean, who = sessionId) =>
        policy.reportClientActivity(who, RpcClientId.make(1), {
          clientId: "desktop",
          clientKind: "web",
          visible: true,
          focused: true,
          recentlyInteracted,
          scopes: [{ type: "thread", threadId: CHAT }],
          observedAt: now,
        });
      yield* look(true);
      yield* silent("the person looks at the chat", settled());
      yield* look(false);
      yield* tell(settled());
      assert.lengthOf(pushService.sent, 1, "the chat is open, but the person left");
      const watcher = yield* (yield* SessionStore.SessionStore).issue({
        subject: "watcher",
        scopes: [AuthOrchestrationReadScope],
      });
      yield* look(true, watcher.sessionId);
      yield* tell(settled());
      assert.lengthOf(pushService.sent, 2, "somebody looks who may only watch");

      yield* store(
        runEvent(
          "run-2",
          "run.created",
          makeRun(CHAT, RunId.make("run-2"), now, { ordinal: 2, status: "running" }),
        ),
      );
      yield* tell(settled());
      assert.lengthOf(pushService.sent, 2, "a queued message went on");
    }).pipe(Effect.provide(layer));
  });

  it.effect("tells of an outage only after the last try", () => {
    const { pushService, layer } = setup();
    return Effect.gen(function* () {
      const now = yield* DateTime.now;
      yield* store(threadCreatedEvent(`created:${CHAT}`, makeThread(CHAT, now)));
      yield* joinPhone;
      for (const attempt of [0, 1, 2, 3, 4, 5]) {
        const runId = RunId.make(`try-${attempt}`);
        const nodeId = NodeId.make(`try-${attempt}`);
        yield* store(
          nodeUpdatedEvent(`node:${attempt}`, makeNode(CHAT, nodeId, now)),
          runEvent(
            runId,
            "run.created",
            makeRun(CHAT, runId, now, {
              ordinal: attempt + 1,
              status: "failed",
              rootNodeId: nodeId,
              ...(attempt === 0
                ? {}
                : { manualContinuationOfRunId: RunId.make(`try-${attempt - 1}`) }),
            }),
          ),
          turnItemUpdatedEvent(
            `error:${attempt}`,
            makeTurnItem(CHAT, TurnItemId.make(`error:${attempt}`), now, {
              type: "error",
              status: "failed",
              runId,
              nodeId,
              failure: {
                class: "provider_error",
                message: "Overloaded",
                code: "api_error_529",
                retryable: null,
              },
            }),
          ),
        );
        yield* tell({ ...settled("failed"), runId } as MilestoneEvent);
        assert.lengthOf(pushService.sent, attempt === 5 ? 1 : 0, `try ${attempt}`);
      }
    }).pipe(Effect.provide(layer));
  });

  it.effect("tells of a subagent's question in the chat the person knows", () => {
    const { pushService, layer } = setup();
    return Effect.gen(function* () {
      const child = ThreadId.make("thread-child");
      yield* finishedChat(CHAT, { title: "Fix the login page" });
      yield* finishedChat(child, {
        title: "Subagent",
        lineage: { parentThreadId: CHAT, relationshipToParent: "subagent", rootThreadId: CHAT },
      });
      yield* approval(child, "pending");
      const { alerts, open } = yield* joinPhone;
      yield* alerts.setOptions({ ...OPTIONS, showContents: true });
      yield* tell(settled("completed", child));
      yield* tell(asks(child));
      assert.lengthOf(pushService.sent, 1);
      const { title, body, tag } = open(pushService.sent[0]!);
      assert.deepEqual(
        [title, body, tag],
        ["Fix the login page", "Needs your approval\nRun npm publish?", CHAT],
      );
    }).pipe(Effect.provide(layer));
  });

  it.effect("confirms a phone when it reports the test message", () => {
    const { pushService, layer } = setup();
    return Effect.gen(function* () {
      const { alerts, caller, id, listed, open } = yield* joinPhone;
      assert.deepEqual(yield* alerts.test(caller, id), { result: "sent" });
      assert.isNull((yield* listed)[0]!.confirmedAt);
      const { receipt } = open(pushService.sent[0]!);
      assert.isTrue(yield* alerts.received(receipt!));
      assert.isString((yield* listed)[0]!.confirmedAt);
      assert.isFalse(yield* alerts.received(receipt!), "a receipt counts once");
    }).pipe(Effect.provide(layer));
  });

  it.effect("forgets a phone that is removed, gone, or signed out", () => {
    const { pushService, layer } = setup();
    return Effect.gen(function* () {
      yield* finishedChat(CHAT);
      const { alerts, caller, id, input, listed, sessionId } = yield* joinPhone;
      yield* alerts.remove(caller, id);
      assert.deepEqual(yield* alerts.turnOn(sessionId, { ...input, id }), { id: null });
      assert.lengthOf(yield* listed, 0, "an app start does not bring back a removed phone");

      yield* alerts.turnOn(sessionId, input);
      pushService.status = 410;
      yield* tell(settled());
      assert.lengthOf(yield* listed, 0);

      pushService.sent.length = 0;
      yield* alerts.turnOn(sessionId, input);
      yield* (yield* SessionStore.SessionStore).revoke(sessionId);
      yield* tell(settled());
      assert.lengthOf(pushService.sent, 0);
    }).pipe(Effect.provide(layer));
  });

  describe("a device that may only watch, against another phone", () => {
    const watching = Effect.gen(function* () {
      const phone = yield* joinPhone;
      const { sessionId } = yield* (yield* SessionStore.SessionStore).issue({ subject: "watcher" });
      const own = makePhone("https://web.push.apple.com/watcher");
      return {
        ...phone,
        own,
        watcher: { sessionId, managesDevices: false },
        manager: { sessionId, managesDevices: true },
      };
    });

    it.effect("status: does not show it, except to whoever manages devices", () => {
      const { layer } = setup();
      return Effect.gen(function* () {
        const { alerts, id, manager, watcher } = yield* watching;
        assert.deepEqual((yield* alerts.status(watcher)).phones, []);
        assert.deepEqual(
          (yield* alerts.status(manager)).phones.map((phone) => phone.id),
          [id],
        );
      }).pipe(Effect.provide(layer));
    });

    it.effect("turnOn: gets an entry of its own and leaves that phone's alone", () => {
      const { pushService, layer } = setup();
      return Effect.gen(function* () {
        yield* finishedChat(CHAT);
        const { alerts, id, input, listed, open, own, watcher } = yield* watching;
        const stolen = yield* alerts.turnOn(watcher.sessionId, {
          ...input,
          subscription: own.subscription,
          id,
        });
        assert.notStrictEqual(stolen.id, id);
        assert.deepEqual(
          (yield* listed).map((phone) => phone.id),
          [id],
        );
        yield* tell(settled());
        assert.lengthOf(pushService.sent, 2);
        assert.strictEqual(open(pushService.sent[0]!).body, "Finished");

        const guessed = {
          endpoint: input.subscription.endpoint,
          keys: own.subscription.keys,
        };
        const refused = yield* Effect.flip(
          alerts.turnOn(watcher.sessionId, { ...input, subscription: guessed }),
        );
        assert.strictEqual(refused.reason, "unsupported-endpoint");
        assert.lengthOf(yield* listed, 1);
      }).pipe(Effect.provide(layer));
    });

    it.effect("test: sends nothing to it", () => {
      const { pushService, layer } = setup();
      return Effect.gen(function* () {
        const { alerts, id, manager, watcher } = yield* watching;
        assert.deepEqual(yield* alerts.test(watcher, id), { result: "gone" });
        assert.lengthOf(pushService.sent, 0);
        assert.deepEqual(yield* alerts.test(manager, id), { result: "sent" });
      }).pipe(Effect.provide(layer));
    });

    it.effect("remove: keeps it, but takes away its own", () => {
      const { layer } = setup();
      return Effect.gen(function* () {
        const { alerts, id, input, listed, manager, own, watcher } = yield* watching;
        yield* alerts.remove(watcher, id);
        assert.lengthOf(yield* listed, 1);
        const mine = yield* alerts.turnOn(watcher.sessionId, {
          ...input,
          subscription: own.subscription,
        });
        yield* alerts.remove(watcher, mine.id!);
        assert.deepEqual((yield* alerts.status(watcher)).phones, []);
        yield* alerts.remove(manager, id);
        assert.lengthOf(yield* listed, 0);
      }).pipe(Effect.provide(layer));
    });

    it.effect("renew and received: need what only that phone knows", () => {
      const { layer } = setup();
      return Effect.gen(function* () {
        const { alerts, id, own } = yield* watching;
        assert.isFalse(yield* alerts.renew(id, own.subscription));
        assert.isFalse(yield* alerts.received(id));
      }).pipe(Effect.provide(layer));
    });
  });

  it.effect("keeps a phone's entry when it signs in again with the same subscription", () => {
    const { layer } = setup();
    return Effect.gen(function* () {
      const { alerts, id, input } = yield* joinPhone;
      const again = yield* (yield* SessionStore.SessionStore).issue({ subject: "phone" });
      assert.deepEqual(yield* alerts.turnOn(again.sessionId, { ...input, id }), { id });
    }).pipe(Effect.provide(layer));
  });

  it("reads quiet hours in the person's time zone, past midnight too", () => {
    const hours = { start: "22:00", end: "07:00", timeZone: "America/New_York" };
    const quietAt = (iso: string) => PhoneAlerts.isQuietAt(hours, DateTime.makeUnsafe(iso));
    assert.isTrue(quietAt("2026-01-10T03:00:00Z"));
    assert.isTrue(quietAt("2026-01-10T11:59:00Z"));
    assert.isFalse(quietAt("2026-01-10T12:00:00Z"));
    assert.isFalse(quietAt("2026-01-10T02:59:00Z"));
  });
});
