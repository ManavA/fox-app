import { expect, it } from "@effect/vitest";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import {
  eventually,
  makeComputer,
  pairComputers,
  type TestComputer,
} from "./PairedComputers.testkit.ts";
import * as PairClient from "./PairClient.ts";
import * as PairedWorkers from "./PairedWorkers.ts";
import { pairOrigin } from "./PairRoutes.ts";

const Who = Schema.Struct({ access: Schema.String, linked: Schema.Boolean });
const WhoToolkit = Toolkit.make(
  Tool.make("who", {
    description: "Reports the calling client.",
    success: Who,
    failure: OrchestratorMcpFailure,
    failureMode: "return",
    dependencies: [McpInvocationContext.McpInvocationContext],
  }),
);
const tools = McpHttpServer.toolkitRegistration(
  WhoToolkit,
  McpToolAccess.toLayer(WhoToolkit, {
    who: McpToolAccess.reads(() =>
      Effect.map(McpInvocationContext.McpInvocationContext, ({ client }) => ({
        access: client?.access ?? "none",
        linked: client?.linked === true,
      })),
    ),
  }),
);

const twoComputers = Effect.gen(function* () {
  const a = yield* makeComputer("a");
  const b = yield* makeComputer("b");
  return { a, b, atA: yield* a.serve(tools), atB: yield* b.serve(tools) };
});

const linkFrom = (from: TestComputer, to: TestComputer) =>
  eventually(from.links.get(to.id), Option.isSome).pipe(Effect.map(Option.getOrThrow));
const signedInAt = (computer: TestComputer) => computer.auth.listSessions();
const keyOf = (computer: TestComputer) =>
  Effect.map(computer.keys.list, (rows) => rows[0]!.fingerprint);

/** What an agent on `from` hears from a tool on `to`. */
const askWho = (from: TestComputer, to: TestComputer) =>
  from.client.call({
    environmentId: to.id,
    tool: "who",
    arguments: {},
    limits: { runtimeMode: "full-access", interactionMode: "default" },
    success: Who,
  });

/** Any request at the door of `at`, as the computer `from`. */
const knock = Effect.fnUntraced(function* (
  at: TestComputer,
  from: TestComputer,
  method: string,
  path: string,
) {
  const port = yield* at.door.port;
  return yield* PairClient.request({
    identity: yield* from.keys.identity,
    via: PairClient.tcp("127.0.0.1", port!),
    method,
    path,
    body: {},
  });
});

it.live("paired with workers, each computer's agents reach the other one over the pair alone", () =>
  Effect.gen(function* () {
    const { a, b } = yield* twoComputers;
    yield* pairComputers(a, b, { asked: "workers" });
    for (const [from, to] of [
      [a, b],
      [b, a],
    ] as const) {
      const link = yield* linkFrom(from, to);
      expect(link.access).toBe("auto-accept-edits");
      expect(link.urls).toEqual([pairOrigin(yield* keyOf(from))]);
      expect(yield* askWho(from, to)).toEqual({ access: "auto-accept-edits", linked: true });
    }
  }),
);

it.live("memory alone gives no link and no way to the main server", () =>
  Effect.gen(function* () {
    const { a, b } = yield* twoComputers;
    yield* pairComputers(a, b, { asked: "memory" });
    yield* b.pairs.refresh;
    expect((yield* knock(a, b, "POST", "/api/pair/link")).status).toBe(403);
    expect((yield* knock(a, b, "GET", "/.well-known/t3/environment")).status).toBe(403);
    expect(Option.isNone(yield* b.links.get(a.id))).toBe(true);
    expect(yield* signedInAt(a)).toEqual([]);
  }),
);

it.live("the door passes on only what a link uses", () =>
  Effect.gen(function* () {
    const { a, b } = yield* twoComputers;
    yield* pairComputers(a, b, { asked: "full-access" });
    yield* linkFrom(b, a);
    expect((yield* knock(a, b, "GET", "/.well-known/t3/environment")).status).toBe(200);
    for (const [method, path] of [
      ["GET", "/"],
      ["GET", "/ws"],
      ["POST", "/.well-known/t3/environment"],
      ["POST", "/oauth/token"],
      ["POST", "/oauth/mcp/token"],
      ["POST", "/api/peer-link/client-pairing"],
      ["GET", "/api/orchestration/threads/x"],
      ["GET", "/api/assets/../orchestration/threads/x"],
      ["GET", "/api/assets/%2e%2e/orchestration/threads/x"],
      ["GET", "/api/assets//x"],
    ] as const) {
      expect([path, (yield* knock(a, b, method, path)).status]).toEqual([path, 403]);
    }
  }),
);

it.live("less access ends the sign-in at once, and more gives a new one", () =>
  Effect.gen(function* () {
    const { a, b, atA } = yield* twoComputers;
    yield* pairComputers(a, b, { asked: "full-access" });
    yield* linkFrom(b, a);
    const { token } = yield* b.links.resolve(a.id);
    // The same token at the server's own port, where the door cannot help.
    const direct = HttpClientRequest.post(`${atA.url}/mcp`).pipe(
      HttpClientRequest.bearerToken(token),
      HttpClientRequest.bodyJsonUnsafe({}),
      HttpClient.execute,
      Effect.map(({ status }) => status),
      Effect.provide(FetchHttpClient.layer),
    );
    expect(yield* direct).not.toBe(401);

    yield* a.pairs.setAccess(b.id, "memory");
    expect(yield* direct).toBe(401);
    expect(yield* signedInAt(a)).toEqual([]);
    yield* eventually(b.links.get(a.id), Option.isNone);

    yield* a.pairs.setAccess(b.id, "workers");
    expect((yield* linkFrom(b, a)).access).toBe("auto-accept-edits");
    yield* eventually(signedInAt(a), (sessions) => sessions.length === 1);
  }),
);

it.live.each([
  [
    "turning the switch off",
    (a: TestComputer, b: TestComputer) => a.pairs.setAnswersWork(b.id, false),
  ],
  ["removing the pair", (a: TestComputer, b: TestComputer) => a.pairs.remove(b.id)],
] as const)("%s waits for an answer under way and ends the right with it", ([, end]) =>
  Effect.gen(function* () {
    const { a, b } = yield* twoComputers;
    yield* pairComputers(a, b, { asked: "workers" });
    yield* linkFrom(b, a);
    const workers = Context.get(a.context, PairedWorkers.PairedWorkers);
    const sessionId = (yield* a.keys.list)[0]!.sessionId!;
    const answering = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const answer = yield* workers
      .whileAnswering(
        sessionId,
        Deferred.succeed(answering, undefined).pipe(Effect.andThen(Deferred.await(release))),
      )
      .pipe(Effect.forkScoped);
    yield* Deferred.await(answering);
    const ended = yield* Effect.forkScoped(end(a, b));
    // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- shows that nothing ends while the answer holds the lock
    yield* Effect.sleep("50 millis");
    expect(ended.pollUnsafe()).toBeUndefined();
    yield* Deferred.succeed(release, undefined);
    expect(Option.isSome(yield* Fiber.join(answer))).toBe(true);
    yield* Fiber.join(ended);
    const late = yield* workers.whileAnswering(sessionId, Effect.succeed("late"));
    expect(Option.isNone(late)).toBe(true);
  }),
);

it.live("a pair for memory alone answers for nobody", () =>
  Effect.gen(function* () {
    const { a, b } = yield* twoComputers;
    yield* pairComputers(a, b, { asked: "memory" });
    expect((yield* a.keys.list)[0]!.answersWork).toBe(false);
  }),
);

it.live("removing a pair ends both links and both sign-ins", () =>
  Effect.gen(function* () {
    const { a, b } = yield* twoComputers;
    yield* pairComputers(a, b, { asked: "workers" });
    yield* linkFrom(a, b);
    yield* linkFrom(b, a);
    expect((yield* a.pairs.remove(b.id)).toldThere).toBe(true);
    for (const computer of [a, b]) {
      yield* eventually(signedInAt(computer), (sessions) => sessions.length === 0);
      yield* eventually(computer.links.list, (links) => links.length === 0);
    }
  }),
);

it.live("signs in again after the other computer ended the sign-in while this one was away", () =>
  Effect.gen(function* () {
    const { a, b } = yield* twoComputers;
    yield* pairComputers(a, b, { asked: "workers" });
    const before = yield* linkFrom(b, a);
    yield* eventually(signedInAt(a), (sessions) => sessions.length === 1);
    const row = (yield* a.keys.list)[0]!;
    yield* a.auth.revokeSession(row.sessionId!);
    yield* a.keys.setSession(b.id, null);
    yield* b.pairs.refresh;
    const after = yield* eventually(
      linkFrom(b, a),
      ({ linkedAt }) => !DateTime.Equivalence(linkedAt, before.linkedAt),
    );
    expect(after.access).toBe("auto-accept-edits");
    expect((yield* askWho(b, a)).linked).toBe(true);
  }),
);
