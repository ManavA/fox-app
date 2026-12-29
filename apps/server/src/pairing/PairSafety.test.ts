// oxlint-disable-next-line effecttsgo/node-builtin-import -- A linked computer that is not paired runs a server of its own.
import * as NodeHttp from "node:http";
import * as NodeDgram from "node:dgram";
import * as NodeNet from "node:net";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- TLS runs over Node streams.
import * as NodeStream from "node:stream";
import * as NodeTls from "node:tls";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { expect, it } from "@effect/vitest";
import { AuthStandardClientScopes } from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { NearbyComputer } from "@t3tools/contracts/pairing";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

import { descriptorOf, servePeer } from "../peer/PeerLinks.testkit.ts";
import * as PairClient from "./PairClient.ts";
import { makeCertificate } from "./pairCertificate.ts";
import {
  layerPairNetwork,
  makeComputer,
  pairComputers,
  type TestComputer,
} from "./PairedComputers.testkit.ts";
import * as PairDoor from "./PairDoor.ts";
import * as PairedWorkers from "./PairedWorkers.ts";
import { codeKey, makeNonce, proofOf } from "./pairProof.ts";

const eventually = <A, E>(read: Effect.Effect<A, E>, matches: (value: A) => boolean) =>
  read.pipe(
    // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- Two servers settle this over real sockets, and neither announces it.
    Effect.repeat({ until: matches, schedule: Schedule.spaced("20 millis") }),
    Effect.timeout("10 seconds"),
  );

const twoComputers = Effect.gen(function* () {
  const a = yield* makeComputer("a");
  const b = yield* makeComputer("b");
  return { a, b, atA: yield* a.serve(Layer.empty), atB: yield* b.serve(Layer.empty) };
});

const linkFrom = (from: TestComputer, to: TestComputer) =>
  eventually(from.links.get(to.id), Option.isSome).pipe(Effect.map(Option.getOrThrow));

const knock = Effect.fnUntraced(function* (
  at: TestComputer,
  from: TestComputer,
  path: string,
  body: unknown = {},
) {
  const port = yield* at.door.port;
  return yield* PairClient.request({
    identity: yield* from.keys.identity,
    via: () => PairClient.tcp("127.0.0.1", port!),
    path: `${PairDoor.PAIR_PATH}${path}`,
    body,
  });
});

/** What the token that `from` holds for `to` gets at that server's own port. */
const tokenAt = Effect.fnUntraced(function* (url: string, token: string) {
  const { status } = yield* HttpClientRequest.post(`${url}/mcp`).pipe(
    HttpClientRequest.bearerToken(token),
    HttpClientRequest.bodyJsonUnsafe({}),
    HttpClient.execute,
  );
  return status;
}, Effect.provide(FetchHttpClient.layer));

const linkWorks = (from: TestComputer, to: TestComputer, url: string) =>
  from.links.resolve(to.id).pipe(
    Effect.flatMap(({ token }) => tokenAt(url, token)),
    Effect.map((status) => status !== 401),
    Effect.orElseSucceed(() => false),
  );

const greeting = (id: string, more: object = {}) => ({
  pairing: 1,
  computer: { environmentId: id, label: `Computer ${id}`, os: "linux", version: "1" },
  addresses: [],
  access: "workers",
  session: null,
  ...more,
});

/** A clock that `shift` moves; time still passes at its own rate. */
const movableClock = Effect.gen(function* () {
  const clock = yield* Clock.Clock;
  let shift = 0;
  return {
    move: (by: Duration.Duration) => {
      shift += Duration.toMillis(by);
    },
    clock: Object.assign(Object.create(clock) as Clock.Clock, {
      currentTimeMillisUnsafe: () => clock.currentTimeMillisUnsafe() + shift,
      currentTimeMillis: Effect.map(clock.currentTimeMillis, (now) => now + shift),
      currentTimeNanosUnsafe: () => clock.currentTimeNanosUnsafe() + BigInt(shift) * 1_000_000n,
      currentTimeNanos: Effect.map(
        clock.currentTimeNanos,
        (now) => now + BigInt(shift) * 1_000_000n,
      ),
    }),
  };
});

it.live("sends no work to a computer because that one says it may", () =>
  Effect.gen(function* () {
    const { a, b } = yield* twoComputers;
    yield* pairComputers(a, b, { asked: "memory" });
    yield* b.pairs.setAccess(a.id, "full-access");
    yield* a.until(({ computers }) => computers[0]?.theirAccess === "full-access");
    yield* a.pairs.refresh;
    expect(Option.isNone(yield* a.links.get(b.id))).toBe(true);
    expect((yield* a.until(() => true)).computers[0]?.sendsWork).toBe(false);

    yield* a.pairs.setSendsWork(b.id, true);
    expect((yield* linkFrom(a, b)).access).toBe("full-access");
    yield* a.pairs.setSendsWork(b.id, false);
    yield* eventually(a.links.get(b.id), Option.isNone);
    yield* a.pairs.refresh;
    expect(Option.isNone(yield* a.links.get(b.id))).toBe(true);
  }),
);

it.live("never moves a link of another kind, nor shows its token to the pair", () =>
  Effect.gen(function* () {
    const a = yield* makeComputer("a");
    yield* a.serve(Layer.empty);
    const server = yield* Layer.build(
      Layer.fresh(
        NodeHttpServer.layer(() => NodeHttp.createServer(), { host: "127.0.0.1", port: 0 }),
      ),
    );
    const victim = yield* servePeer(descriptorOf("victim", "Victim"), Layer.empty).pipe(
      Effect.provideContext(server),
    );
    const { credential } = yield* victim.auth.issuePairingCredential({
      access: "auto-accept-edits",
      purpose: "peer-link",
    });
    yield* a.links.link({
      url: victim.url,
      pairingCode: credential,
      access: "auto-accept-edits",
    });
    const id = EnvironmentId.make("victim");
    const before = Option.getOrThrow(yield* a.links.get(id));
    const { token } = yield* a.links.resolve(id);

    const hostile = yield* makeComputer("victim");
    yield* hostile.serve(Layer.empty);
    yield* a.pairs.showCode;
    const shown = yield* a.step("code");
    yield* hostile.pairs.join({ code: shown.code, address: shown.addresses[0]! });
    yield* hostile.pairs.confirm("full-access");
    const { step } = yield* a.until(({ step }) => step.step === "confirm" && step.asked !== null);
    expect(step).toMatchObject({ linked: true });
    yield* a.pairs.confirm("full-access");
    yield* hostile.step("paired");
    yield* hostile.pairs.refresh;
    yield* a.pairs.refresh;
    expect(Option.getOrThrow(yield* a.links.get(id)).urls).toEqual(before.urls);
    expect(yield* tokenAt(victim.url, token)).not.toBe(401);
  }),
);

it.live("refuses a computer that gives this one's own id", () =>
  Effect.gen(function* () {
    const a = yield* makeComputer("a");
    const other = yield* makeComputer("other");
    yield* a.pairs.showCode;
    const { code } = yield* a.step("code");
    const hello = (yield* knock(a, other, "hello")).body as {
      readonly salt: string;
      readonly nonce: string;
    };
    const joinerNonce = makeNonce();
    const proof = proofOf(yield* codeKey(code, hello.salt), "join", {
      host: (yield* a.keys.identity).fingerprint,
      joiner: (yield* other.keys.identity).fingerprint,
      hostNonce: hello.nonce,
      joinerNonce,
    });
    const { computer } = greeting("a");
    const answer = yield* knock(a, other, "join", { computer, nonce: joinerNonce, proof });
    expect(answer.status).toBe(403);
    expect((yield* a.until(() => true)).step.step).toBe("code");
  }),
);

it.live("links again after the sign-in was revoked, without waiting for the next contact", () =>
  Effect.gen(function* () {
    const { a, b, atA } = yield* twoComputers;
    yield* pairComputers(a, b, { asked: "workers" });
    yield* linkFrom(b, a);
    yield* a.auth.revokeSession((yield* a.keys.list)[0]!.sessionId!);
    const ask = b.client.call({
      environmentId: a.id,
      tool: "none",
      arguments: {},
      limits: { runtimeMode: "full-access", interactionMode: "default" },
      success: Schema.Unknown,
    });
    yield* Effect.ignore(ask);
    yield* eventually(linkWorks(b, a, atA.url), (works) => works);
  }),
);

it.live("a sign-in whose answer got lost, and a copied data folder, leave the link working", () =>
  Effect.gen(function* () {
    const { a, b, atA } = yield* twoComputers;
    yield* pairComputers(a, b, { asked: "workers" });
    yield* linkFrom(b, a);
    const { sessionId } = (yield* a.keys.list)[0]!;
    expect((yield* knock(a, b, "link")).status).toBe(200);
    expect((yield* a.keys.list)[0]!.sessionId).toBe(sessionId);
    expect(yield* linkWorks(b, a, atA.url)).toBe(true);

    const copy = yield* makeComputer("b");
    yield* copy.serve(Layer.empty);
    yield* copy.secrets.set("pair-key", Option.getOrThrow(yield* b.secrets.get("pair-key")));
    yield* copy.keys.save({ ...(yield* b.keys.list)[0]!, theirSession: null }, new Uint8Array(32));
    yield* copy.pairs.refresh;
    yield* eventually(linkWorks(copy, a, atA.url), (works) => works);
    yield* b.pairs.refresh;
    expect(yield* linkWorks(b, a, atA.url)).toBe(true);
  }),
);

it.live("ends what a key signed in with when it pairs again under a new id", () =>
  Effect.gen(function* () {
    const { a, b, atA } = yield* twoComputers;
    yield* pairComputers(a, b, { asked: "full-access" });
    yield* linkFrom(b, a);
    yield* linkFrom(a, b);
    const { token } = yield* b.links.resolve(a.id);
    const again = yield* makeComputer("again");
    yield* again.secrets.set("pair-key", Option.getOrThrow(yield* b.secrets.get("pair-key")));
    yield* a.pairs.showCode;
    const shown = yield* a.step("code");
    yield* again.pairs.join({ code: shown.code, address: shown.addresses[0]! });
    yield* again.pairs.confirm("memory");
    const { step } = yield* a.until(({ step }) => step.step === "confirm" && step.asked !== null);
    expect(step).toMatchObject({ replaces: true });
    yield* a.pairs.confirm("memory");
    expect(yield* tokenAt(atA.url, token)).toBe(401);
    yield* eventually(a.links.get(b.id), Option.isNone);
  }),
);

it.live("one computer that never answers does not hold up the links to others", () =>
  Effect.gen(function* () {
    const { a, b } = yield* twoComputers;
    const silent = yield* makeComputer("silent");
    yield* pairComputers(a, silent, { asked: "workers" });
    const stall = yield* Effect.acquireRelease(
      Effect.callback<NodeNet.Server>((resume) => {
        const server = NodeNet.createServer((socket) => {
          socket.on("error", () => undefined);
        });
        server.listen(0, "127.0.0.1", () => resume(Effect.succeed(server)));
      }),
      (server) => Effect.sync(() => server.close()),
    );
    const { port } = stall.address() as NodeNet.AddressInfo;
    const addresses = Array.from({ length: 8 }, () => `127.0.0.1:${port}`);
    for (let index = 0; index < 5; index += 1) {
      yield* knock(a, silent, "hello", greeting("silent", { addresses }));
    }
    yield* a.pairs.cancel;
    yield* pairComputers(a, b, { asked: "workers" });
    yield* linkFrom(a, b).pipe(Effect.timeout("4 seconds"));
  }),
);

/** A socket to that port; `index` spreads them over addresses, as each has its own limit. */
const strangerAt = (port: number, index: number) =>
  Effect.acquireRelease(
    Effect.callback<NodeNet.Socket>((resume) => {
      const socket = NodeNet.connect({
        host: "127.0.0.1",
        port,
        localAddress: `127.0.0.${2 + (index >> 4)}`,
      });
      socket.on("error", () => undefined);
      socket.once("connect", () => resume(Effect.succeed(socket)));
    }),
    (socket) => Effect.sync(() => socket.destroy()),
  );
const sixtyFour = Array.from({ length: 64 }, (_, index) => index);

it.live("idle connections of strangers do not lock out a paired computer", () =>
  Effect.gen(function* () {
    const { a, b } = yield* twoComputers;
    yield* pairComputers(a, b, { asked: "memory" });
    const port = (yield* a.door.port)!;
    yield* Effect.forEach(sixtyFour, (index) => strangerAt(port, index));
    expect((yield* knock(a, b, "hello", greeting("b"))).status).toBe(200);
  }),
);

it.live("a stranger that finished TLS makes room before a connection that says who it is", () =>
  Effect.gen(function* () {
    const { a, b } = yield* twoComputers;
    yield* pairComputers(a, b, { asked: "memory" });
    const port = (yield* a.door.port)!;
    const { key, certificate } = makeCertificate();
    const finished = yield* Effect.forEach(sixtyFour.slice(1), (index) =>
      strangerAt(port, index).pipe(
        Effect.flatMap((socket) =>
          Effect.callback<NodeNet.Socket>((resume) => {
            const tls = NodeTls.connect({
              socket,
              key,
              cert: certificate,
              rejectUnauthorized: false,
            });
            tls.on("error", () => undefined);
            tls.once("secureConnect", () => resume(Effect.succeed(socket)));
          }),
        ),
      ),
    );
    // This one stands for a paired computer in the middle of its handshake.
    const waiting = yield* strangerAt(port, 0);
    yield* strangerAt(port, 80);
    yield* eventually(
      Effect.sync(() => finished.filter((socket) => socket.closed || socket.readableEnded).length),
      (gone) => gone > 0,
    );
    expect(waiting.readableEnded || waiting.closed).toBe(false);
  }),
);

it.live("a made-up beacon does not hide the computer it copies", () =>
  Effect.gen(function* () {
    const a = yield* makeComputer("a");
    const b = yield* makeComputer("b");
    yield* a.pairs.showCode;
    const shown = yield* a.step("code");
    const { group } = yield* PairDoor.PairNetwork.pipe(Effect.provide(layerPairNetwork));
    const socket = yield* Effect.acquireRelease(
      Effect.callback<NodeDgram.Socket>((resume) => {
        const made = NodeDgram.createSocket("udp4");
        made.bind(0, () => {
          made.setMulticastInterface("127.0.0.1");
          resume(Effect.succeed(made));
        });
      }),
      (made) => Effect.sync(() => made.close()),
    );
    const { computer } = greeting("a");
    const beacon = JSON.stringify({ pairing: 1, computer, port: 6666 });
    const both = (list: ReadonlyArray<NearbyComputer>) =>
      list.some(({ address }) => address === shown.addresses[0]) &&
      list.some(({ address }) => address === "127.0.0.1:6666");
    const seen = yield* b.pairs.nearby.pipe(
      Stream.tap(() =>
        Effect.sync(() => socket.send(beacon, group.port, group.address, () => undefined)),
      ),
      Stream.filter(both),
      Stream.runHead,
      Effect.timeout("5 seconds"),
    );
    expect(Option.isSome(seen)).toBe(true);
  }),
);

it.live("a code and an agreement end by the clock, even if the computer slept", () =>
  Effect.gen(function* () {
    const { clock, move } = yield* movableClock;
    const a = yield* makeComputer("a").pipe(Effect.provideService(Clock.Clock, clock));
    const b = yield* makeComputer("b");
    yield* a.pairs.showCode;
    const late = yield* a.step("code");
    move(Duration.hours(3));
    expect(
      (yield* Effect.flip(b.pairs.join({ code: late.code, address: late.addresses[0]! }))).reason,
    ).toBe("code_ended");

    yield* eventually(
      a.pairs.cancel.pipe(Effect.andThen(a.until(() => true))),
      ({ step }) => step.step === "idle",
    );
    yield* a.pairs.showCode.pipe(Effect.provideService(Clock.Clock, clock));
    const shown = yield* a.step("code");
    yield* b.pairs.join({ code: shown.code, address: shown.addresses[0]! });
    yield* b.pairs.confirm("memory");
    yield* a.until(({ step }) => step.step === "confirm" && step.asked !== null);
    move(Duration.hours(3));
    const confirm = a.pairs.confirm("memory").pipe(Effect.provideService(Clock.Clock, clock));
    expect((yield* Effect.flip(confirm)).reason).toBe("code_ended");
    expect(yield* a.keys.list).toEqual([]);
  }),
);

it.live("pairing again ends the same way on both computers", () =>
  Effect.gen(function* () {
    const a = yield* makeComputer("a", { code: Duration.seconds(2) });
    const b = yield* makeComputer("b");
    yield* pairComputers(a, b, { asked: "memory" });
    yield* a.pairs.cancel;
    yield* b.pairs.cancel;
    yield* a.pairs.showCode;
    const shown = yield* a.step("code");
    yield* b.pairs.join({ code: shown.code, address: shown.addresses[0]! });
    yield* b.pairs.confirm("workers");
    yield* a.until(({ step }) => step.step === "confirm" && step.asked !== null);
    // Nobody answers on the first computer.
    yield* a.step("failed");
    yield* b.step("failed");
    const secretFor = (at: TestComputer) =>
      Effect.flatMap(at.keys.list, ([row]) => at.keys.pairSecret(row!.fingerprint)).pipe(
        Effect.map((secret) => Buffer.from(Option.getOrThrow(secret)).toString("hex")),
      );
    expect(yield* secretFor(a)).toBe(yield* secretFor(b));
    expect((yield* b.keys.list)[0]!.access).toBe("memory");
  }),
);

it.live("removing a computer revokes the pairing codes that it had made here", () =>
  Effect.gen(function* () {
    const { a, b } = yield* twoComputers;
    yield* pairComputers(a, b, { asked: "full-access" });
    yield* linkFrom(b, a);
    const callerSessionId = (yield* a.keys.list)[0]!.sessionId!;
    yield* a.auth.createPairingLink({ callerSessionId, label: "x" });
    yield* a.auth.createPairingLink({ label: "mine" });
    yield* a.pairs.remove(b.id);
    expect((yield* a.auth.listPairingLinks()).map(({ label }) => label)).toEqual(["mine"]);
  }),
);

it.live("less access ends the clients that full access let in, and stops its free work", () =>
  Effect.gen(function* () {
    const { a, b, atA } = yield* twoComputers;
    yield* pairComputers(a, b, { asked: "full-access" });
    yield* linkFrom(b, a);
    const { token } = yield* b.links.resolve(a.id);
    const sessionId = (yield* a.keys.list)[0]!.sessionId!;
    const mint = HttpClientRequest.post(`${atA.url}/api/peer-link/client-pairing`).pipe(
      HttpClientRequest.bearerToken(token),
      HttpClientRequest.bodyJsonUnsafe({ scopes: AuthStandardClientScopes, clientLabel: "x" }),
      HttpClient.execute,
      Effect.flatMap(
        HttpClientResponse.schemaBodyJson(Schema.Struct({ credential: Schema.String })),
      ),
      Effect.provide(FetchHttpClient.layer),
    );
    const signIn = (credential: string) =>
      a.auth.exchangeBootstrapCredentialForAccessToken(credential, undefined, {
        deviceType: "bot",
      });
    yield* signIn((yield* mint).credential);
    const unspent = yield* mint;
    const ended = yield* Context.get(a.context, PairedWorkers.PairedWorkers).ended.pipe(
      Stream.take(2),
      Stream.runCollect,
      Effect.forkScoped({ startImmediately: true }),
    );
    const child = (yield* a.auth.listSessions()).find((row) => row.sessionId !== sessionId)!;

    yield* a.pairs.setAccess(b.id, "workers");
    expect((yield* a.auth.listSessions()).map((row) => row.sessionId)).toEqual([sessionId]);
    yield* signIn(unspent.credential).pipe(Effect.flip);
    expect(yield* Fiber.join(ended)).toEqual([
      { sessionId: child.sessionId, work: "all" },
      { sessionId, work: "full-access" },
    ]);
  }),
);

it.live("a new sign-in of a pair leaves nothing of the one before", () =>
  Effect.gen(function* () {
    const { a, b } = yield* twoComputers;
    yield* pairComputers(a, b, { asked: "full-access" });
    yield* linkFrom(b, a);
    const first = (yield* a.keys.list)[0]!.sessionId!;
    const { credential } = yield* a.auth.createPairingLink({ callerSessionId: first });
    const { access_token } = yield* a.auth.exchangeBootstrapCredentialForAccessToken(
      credential,
      undefined,
      { deviceType: "bot" },
    );
    const child = yield* a.auth.authenticateHttpRequest({
      headers: { authorization: `Bearer ${access_token}` },
      cookies: {},
    } as never);
    // It keeps itself, so only the pair's own sign-in ends here.
    yield* a.auth.revokeOtherClientSessions(child.sessionId);
    yield* b.pairs.refresh;
    yield* eventually(
      a.auth.listSessions(),
      (rows) => rows.length > 0 && rows.every((row) => row.sessionId !== child.sessionId),
    );
  }),
);

it.live("shows a clean name, keeps the one it was paired as, and checks the protocol", () =>
  Effect.gen(function* () {
    const { a, b } = yield* twoComputers;
    yield* pairComputers(a, b, { asked: "memory" });
    const renamed = greeting("b", { access: "memory" });
    const answer = yield* knock(a, b, "hello", {
      ...renamed,
      computer: { ...renamed.computer, label: "Mac mini\u202e\n(this computer)" },
    });
    expect(answer.status).toBe(200);
    expect(
      (yield* a.until(({ computers }) => computers[0]?.label !== "Computer b")).computers[0],
    ).toMatchObject({ label: "Mac mini (this computer)", pairedAs: "Computer b" });
    const other = yield* knock(a, b, "hello", { ...renamed, pairing: 99 });
    expect([other.status, other.body]).toEqual([403, { error: "needs_update" }]);
  }),
);

it.live("a clock set back does not stop a new sign-in", () =>
  Effect.gen(function* () {
    const { clock, move } = yield* movableClock;
    const a = yield* makeComputer("a");
    const b = yield* makeComputer("b").pipe(Effect.provideService(Clock.Clock, clock));
    const atA = yield* a.serve(Layer.empty);
    yield* b.serve(Layer.empty);
    yield* pairComputers(a, b, { asked: "workers" });
    yield* linkFrom(b, a);
    yield* a.auth.revokeSession((yield* a.keys.list)[0]!.sessionId!);
    move(Duration.days(-1));
    yield* b.pairs.refresh;
    yield* eventually(linkWorks(b, a, atA.url), (works) => works);
  }),
);

it.live("more or less access changes the sign-in in place", () =>
  Effect.gen(function* () {
    const { a, b } = yield* twoComputers;
    yield* pairComputers(a, b, { asked: "workers" });
    yield* linkFrom(b, a);
    const { sessionId } = (yield* a.keys.list)[0]!;
    const { token } = yield* b.links.resolve(a.id);
    const accessNow = Effect.map(
      a.auth.authenticateMcpClient({
        headers: { authorization: `Bearer ${token}` },
      } as never),
      ({ access }) => access,
    );
    expect(yield* accessNow).toBe("auto-accept-edits");
    yield* a.pairs.setAccess(b.id, "full-access");
    expect(yield* accessNow).toBe("full-access");
    yield* a.pairs.setAccess(b.id, "workers");
    expect(yield* accessNow).toBe("auto-accept-edits");
    expect((yield* a.keys.list)[0]!.sessionId).toBe(sessionId);
  }),
);

it.live("a removal from the other side ends that computer's open connections", () =>
  Effect.gen(function* () {
    const { a, b } = yield* twoComputers;
    yield* pairComputers(a, b, { asked: "workers" });
    const port = (yield* a.door.port)!;
    const { socket } = yield* PairClient.connect({
      identity: yield* b.keys.identity,
      via: () => PairClient.tcp("127.0.0.1", port),
    });
    socket.write("POST /mcp HTTP/1.1\r\nHost: x\r\nContent-Length: 10\r\n\r\n");
    expect((yield* knock(a, b, "remove")).status).toBe(200);
    yield* Effect.callback<void>((resume) => {
      if (socket.destroyed) resume(Effect.void);
      socket.on("error", () => undefined);
      socket.once("close", () => resume(Effect.void));
      socket.resume();
    }).pipe(Effect.timeout("900 millis"));
  }),
);

it.live("a computer that was off is asked again when the app opens or the network changes", () =>
  Effect.gen(function* () {
    let addresses = ["127.0.0.1"];
    const timing = { watch: Duration.millis(20), contact: Duration.hours(1) };
    const a = yield* makeComputer("a", timing, undefined, () => addresses);
    const b = yield* makeComputer("b");
    yield* pairComputers(a, b, { asked: "memory" });
    const [row] = yield* eventually(a.keys.list, ([known]) => known!.addresses.length > 0);
    const reachable = (at: ReadonlyArray<string>) => a.keys.setAddresses(row!.environmentId, at);
    const isOff = Effect.gen(function* () {
      yield* reachable(["127.0.0.1:1"]);
      yield* a.pairs.refresh;
      expect((yield* a.until(() => true)).computers[0]?.status).toBe("off");
      yield* reachable(row!.addresses);
    });
    yield* isOff;
    yield* a.pairs.wake;
    expect((yield* a.until(() => true)).computers[0]?.status).toBe("on");
    yield* isOff;
    addresses = ["127.0.0.1", "127.0.0.2"];
    yield* a
      .until(({ computers }) => computers[0]?.status === "on")
      .pipe(Effect.timeout("5 seconds"));
  }),
);

it.live("takes an answer only when HTTP says that it is whole", () =>
  Effect.gen(function* () {
    const identity = makeCertificate();
    const answered = Effect.fnUntraced(function* (text: string) {
      const [near, far] = NodeStream.duplexPair();
      const socket = new NodeTls.TLSSocket(far, {
        ...PairClient.pairTlsOptions(identity),
        isServer: true,
        requestCert: true,
      });
      socket.on("error", () => undefined);
      socket.once("data", () => socket.end(text));
      return yield* PairClient.request({ identity, via: () => near, path: "/", body: {} });
    });
    const head = "HTTP/1.1 200 OK\r\n";
    expect((yield* answered(`${head}content-length: 2\r\n\r\n{}`)).status).toBe(200);
    for (const cut of [`${head}\r\n{}`, `${head}content-length: 9\r\n\r\n{}`]) {
      expect((yield* Effect.flip(answered(cut)))._tag).toBe("PairRequestError");
    }
  }),
);
