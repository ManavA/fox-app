// oxlint-disable-next-line effecttsgo/node-builtin-import -- A relay that misbehaves, which no Effect server does.
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";

import * as NodeWS from "@effect/platform-node/NodeWS";
import { expect, it } from "@effect/vitest";
import type { PairingRelay } from "@t3tools/contracts/pairing";
import { startWorker } from "@t3tools/fox-link/testkit/localWorker";
import {
  LINK_CLOSE,
  LINK_REGISTRATION_PATH,
  linkPairSecrets,
  linkRoomId,
} from "@t3tools/shared/foxLink/protocol";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as TestClock from "effect/testing/TestClock";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { vi } from "vite-plus/test";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { keyHashOf, makeCertificate } from "./pairCertificate.ts";
import {
  eventually,
  makeComputer,
  pairComputers,
  type TestComputer,
} from "./PairedComputers.testkit.ts";
import * as PairKeys from "./PairKeys.ts";
import * as PairRelay from "./PairRelay.ts";
import { pairOrigin } from "./PairRoutes.ts";

const WORD = "a-long-enough-word-for-laptop";

const relayWorker = (settings?: Record<string, string>) =>
  Effect.acquireDisposable(Effect.promise(() => startWorker(settings)));

/** Something at a relay's address that answers each post like this. */
const fakeRelay = Effect.fnUntraced(function* (
  answer: (response: NodeHttp.ServerResponse) => void,
) {
  let posts = 0;
  const server = yield* Effect.acquireRelease(
    Effect.callback<NodeHttp.Server>((resume) => {
      const made = NodeHttp.createServer((request, response) => {
        if (request.method === "POST") posts += 1;
        response.on("error", () => undefined);
        answer(response);
      });
      made.listen(0, "127.0.0.1", () => resume(Effect.succeed(made)));
    }),
    (made) =>
      Effect.sync(() => {
        made.closeAllConnections();
        made.close();
      }),
  );
  const { port } = server.address() as NodeNet.AddressInfo;
  return { url: `http://127.0.0.1:${port}`, posts: () => posts };
});

/** Two paired computers that no longer share a network, unless `near`. */
const twoComputers = Effect.fnUntraced(function* (
  access: "memory" | "workers",
  { near = false } = {},
) {
  let addresses = ["127.0.0.1"];
  // One that came by lately counts as on, so that time is short here.
  const timing = { contact: Duration.millis(100) };
  const a = yield* makeComputer("a", timing, undefined, () => addresses);
  const b = yield* makeComputer("b", timing, undefined, () => addresses);
  yield* a.serve(Layer.empty);
  yield* b.serve(Layer.empty);
  yield* pairComputers(a, b, { asked: access });
  for (const each of [a, b]) yield* each.until(({ computers }) => computers[0]?.status === "on");
  if (near) return { a, b };
  addresses = [];
  yield* a.keys.setAddresses(b.id, ["127.0.0.1:1"]);
  yield* b.keys.setAddresses(a.id, ["127.0.0.1:1"]);
  for (const each of [a, b]) {
    yield* eventually(
      Effect.andThen(each.pairs.refresh, statusAt(each)),
      (status) => status === "off",
    );
  }
  return { a, b };
});

const statusAt = (computer: TestComputer) =>
  Effect.map(
    computer.until(() => true),
    ({ computers }) => computers[0]?.status,
  );
const relayAt = (computer: TestComputer) =>
  Effect.map(
    computer.until(() => true),
    ({ relay }) => relay!,
  );
const isAt = (computer: TestComputer, state: PairingRelay["state"]) =>
  computer.until(({ relay }) => relay?.state === state).pipe(Effect.timeout("20 seconds"));
const roomOf = Effect.fnUntraced(function* (computer: TestComputer) {
  const { fingerprint, keyHash } = (yield* computer.keys.list)[0]!;
  const secret = Option.getOrThrow(yield* computer.keys.pairSecret(fingerprint));
  const { salt } = linkPairSecrets(secret);
  return linkRoomId((yield* computer.keys.identity).keyHash, { peer: keyHash, salt });
});

it.live("reaches a paired computer on another network once both people want that", () =>
  Effect.gen(function* () {
    const worker = yield* relayWorker();
    const { a, b } = yield* twoComputers("workers");
    expect([yield* statusAt(a), (yield* relayAt(a)).state]).toEqual(["off", "off"]);

    yield* a.pairs.setRelay({ on: true, address: worker.url });
    yield* isAt(a, "alone");
    expect(yield* statusAt(a)).toBe("off");
    yield* b.pairs.setRelay({ on: true, address: worker.url });
    for (const each of [a, b]) {
      yield* isAt(each, "connected");
      yield* each.until(({ computers }) => computers[0]?.status === "on");
    }

    // A link's own requests take the same way.
    const origin = pairOrigin((yield* a.keys.list)[0]!.fingerprint);
    const http = Context.get(a.context, HttpClient.HttpClient);
    const answer = yield* http.get(`${origin}/.well-known/t3/environment`);
    expect(answer.status).toBe(200);

    yield* b.pairs.setRelay({ on: false });
    yield* a.until(({ computers }) => computers[0]?.status === "off");
    yield* isAt(a, "alone");
  }),
);

it.live("registers paired computers, reaches the environment and removes the pair", () =>
  Effect.gen(function* () {
    const worker = yield* relayWorker({ ACCESS: "invite", REGISTRATION: "on" });
    const { a, b } = yield* twoComputers("workers");
    for (const each of [a, b]) yield* each.pairs.setRelay({ on: true, address: worker.url });
    yield* a.until(({ computers }) => computers[0]?.status === "on");
    const origin = pairOrigin((yield* a.keys.list)[0]!.fingerprint);
    const http = Context.get(a.context, HttpClient.HttpClient);
    expect((yield* http.get(`${origin}/.well-known/t3/environment`)).status).toBe(200);
    const room = yield* roomOf(a);
    expect((yield* a.pairs.remove(b.id)).toldThere).toBe(true);
    expect(yield* b.keys.list).toEqual([]);
    yield* eventually(
      Effect.promise(() => worker.stored("Room", room)),
      (stored) => JSON.stringify(stored).includes('"ended":1'),
    );
    expect((yield* relayAt(a)).state).toBe("off");
  }),
);

it.live("Remove ends the room of a computer that is off, also when the relay is off too", () =>
  Effect.gen(function* () {
    const worker = yield* relayWorker();
    const { a, b } = yield* twoComputers("memory");
    yield* a.pairs.setRelay({ on: true, address: worker.url });
    yield* isAt(a, "alone");
    yield* Effect.promise(() => worker.change({ SERVICE: "off" }));
    expect((yield* a.pairs.remove(b.id)).toldThere).toBe(false);
    yield* Effect.promise(() => worker.change({}));
    yield* a.pairs.setRelay({ on: true });
    yield* b.pairs.setRelay({ on: true, address: worker.url });
    yield* isAt(b, "ended");
  }),
);

it.live("asks at its address a computer that is on the same network", () =>
  Effect.gen(function* () {
    const worker = yield* relayWorker();
    const { a, b } = yield* twoComputers("memory", { near: true });
    for (const each of [a, b]) yield* each.pairs.setRelay({ on: true, address: worker.url });
    for (const each of [a, b]) yield* isAt(each, "connected");
    const relay = Context.get(a.context, PairRelay.PairRelay);
    const line = yield* relay.line((yield* a.keys.list)[0]!.fingerprint);
    const open = vi.spyOn(line!, "open");
    yield* a.pairs.refresh;
    expect(yield* statusAt(a)).toBe("on");
    expect(open).not.toHaveBeenCalled();
  }),
);

it.live("goes back to the addresses once they answer again", () =>
  Effect.gen(function* () {
    const worker = yield* relayWorker();
    const { a, b } = yield* twoComputers("workers");
    for (const each of [a, b]) yield* each.pairs.setRelay({ on: true, address: worker.url });
    for (const each of [a, b]) {
      yield* isAt(each, "connected");
      yield* each.until(({ computers }) => computers[0]?.status === "on");
    }
    const { fingerprint } = (yield* a.keys.list)[0]!;
    const relay = Context.get(a.context, PairRelay.PairRelay);
    const open = vi.spyOn((yield* relay.line(fingerprint))!, "open");
    const http = Context.get(a.context, HttpClient.HttpClient);
    const ask = http.get(`${pairOrigin(fingerprint)}/.well-known/t3/environment`);

    yield* a.keys.setAddresses(b.id, [`127.0.0.1:${yield* b.door.port}`]);
    yield* a.pairs.refresh;
    open.mockClear();
    expect((yield* ask).status).toBe(200);
    expect(open).not.toHaveBeenCalled();
  }),
);

it.live("tells nothing to where a relay points, and reads only a short answer", () =>
  Effect.gen(function* () {
    const elsewhere = yield* fakeRelay((response) => response.end("{}"));
    const pointing = yield* fakeRelay((response) =>
      response.writeHead(307, { location: elsewhere.url }).end(),
    );
    const { a, b } = yield* twoComputers("memory");
    yield* a.pairs.setRelay({ on: true, address: pointing.url });
    yield* a.pairs.remove(b.id);
    yield* eventually(
      Effect.sync(() => pointing.posts()),
      (posts) => posts > 0,
    );

    let taken = 0;
    const cut = yield* Deferred.make<void>();
    const endless = yield* fakeRelay((response) => {
      const chunk = Buffer.alloc(64 * 1024, 97);
      const more = () => {
        while (taken < 50_000_000 && response.write(chunk)) taken += chunk.length;
      };
      response.on("drain", more);
      response.on("close", () => Deferred.doneUnsafe(cut, Effect.void));
      more();
    });
    const two = yield* twoComputers("memory");
    yield* two.a.pairs.setRelay({ on: true, address: endless.url });
    yield* two.a.pairs.remove(two.b.id);
    yield* Deferred.await(cut).pipe(Effect.timeout("5 seconds"));
    expect(taken).toBeLessThan(20_000_000);
    expect(elsewhere.posts()).toBe(0);
  }),
);

it.live("asks for an invite word, keeps it to itself and says when it is refused", () =>
  Effect.gen(function* () {
    const worker = yield* relayWorker({ ACCESS: "invite", INVITE_LAPTOP: WORD });
    const { a } = yield* twoComputers("memory");
    yield* a.pairs.setRelay({ on: true, address: worker.url });
    yield* isAt(a, "word_needed");
    yield* a.pairs.setRelay({ word: Redacted.make("another-long-word-nobody-gave") });
    yield* isAt(a, "word_refused");
    yield* a.pairs.setRelay({ word: Redacted.make(WORD) });
    const snapshot = yield* isAt(a, "alone");
    expect(snapshot.relay).toMatchObject({ hasWord: true, address: worker.url });
    expect(JSON.stringify(snapshot)).not.toContain(WORD);

    // Another relay must not hear the word that was meant for this one.
    yield* a.pairs.setRelay({ on: false, address: "https://relay.example" });
    expect(yield* relayAt(a)).toMatchObject({ hasWord: false, address: "https://relay.example" });
  }),
);

it.live("says until when the service is paused", () =>
  Effect.gen(function* () {
    const worker = yield* relayWorker({ SERVICE: "off" });
    const { a } = yield* twoComputers("memory");
    const before = yield* DateTime.now;
    yield* a.pairs.setRelay({ on: true, address: worker.url });
    const { relay } = yield* isAt(a, "paused");
    expect(DateTime.isGreaterThan(relay!.until!, before)).toBe(true);
  }),
);

const guestAtRefusingRelay = Effect.fnUntraced(function* (http: HttpClient.HttpClient) {
  const relay = yield* Effect.acquireRelease(
    Effect.callback<NodeWS.WebSocketServer>((resume) => {
      const made: NodeWS.WebSocketServer = new NodeWS.WebSocketServer(
        { host: "127.0.0.1", port: 0 },
        () => resume(Effect.succeed(made)),
      );
      made.on("connection", (socket) => socket.close(LINK_CLOSE.refused));
    }),
    (made) =>
      Effect.sync(() => {
        for (const socket of made.clients) socket.terminate();
        made.close();
      }),
  );
  const { port } = relay.address() as NodeNet.AddressInfo;
  const stored = yield* makeComputer("a");
  const computer = Context.get(
    yield* Layer.build(PairRelay.layer).pipe(
      Effect.provideService(ServerSecretStore.ServerSecretStore, stored.secrets),
      Effect.provideService(PairKeys.PairKeys, stored.keys),
      Effect.provideService(HttpClient.HttpClient, http),
    ),
    PairRelay.PairRelay,
  );
  yield* computer.configure({ on: true, address: `http://127.0.0.1:${port}` });
  const room = { peer: keyHashOf(makeCertificate().publicKey), salt: "a".repeat(22) };
  return { computer, room };
});

it.effect.each([
  { action: "keep the relay on", turnOff: false, arrival: "unreachable", state: "connecting" },
  { action: "turn the relay off", turnOff: true, arrival: "off", state: "off" },
] as const)(
  "reports $arrival when you $action during guest registration",
  ({ turnOff, arrival, state }) =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<string>();
      const http = HttpClient.make((_request, url) =>
        Deferred.succeed(started, url.pathname).pipe(Effect.andThen(Effect.never)),
      );
      const { computer, room } = yield* guestAtRefusingRelay(http);
      const offered = yield* computer
        .addGuest("browser", { room, onStream: () => Effect.void })
        .pipe(Effect.forkScoped);
      expect(yield* Deferred.await(started)).toBe(LINK_REGISTRATION_PATH);
      if (turnOff) yield* computer.configure({ on: false });
      else expect((yield* computer.view).state).toBe("connecting");
      yield* TestClock.adjust("10 seconds");
      expect(yield* Fiber.join(offered)).toBe(arrival);
      yield* TestClock.adjust("5 seconds");
      expect((yield* computer.view).state).toBe(state);
    }),
);

it.effect("retries guest registration at the relay's quota reset", () =>
  Effect.gen(function* () {
    const start = Date.UTC(2027, 0, 1);
    yield* TestClock.setTime(start);
    let posts = 0;
    const http = HttpClient.make((request) =>
      Effect.sync(() => {
        posts += 1;
        return HttpClientResponse.fromWeb(
          request,
          posts === 1
            ? Response.json({ reason: "limit", until: start + 60_000 }, { status: 429 })
            : Response.json({ reason: "off" }, { status: 503 }),
        );
      }),
    );
    const { computer, room } = yield* guestAtRefusingRelay(http);
    const guest = { room, onStream: () => Effect.void };
    expect(yield* computer.addGuest("browser", guest)).toBe("limit");
    expect((yield* computer.view).until).toEqual(DateTime.makeUnsafe(start + 60_000));
    yield* TestClock.adjust("1 minute");
    const refused = yield* Deferred.make<void>();
    yield* computer.serve({
      onStream: () => Effect.void,
      onState: () => Effect.void,
      onGuestState: Deferred.succeed(refused, undefined).pipe(Effect.asVoid),
    });
    const offered = yield* computer.addGuest("browser", guest).pipe(Effect.forkScoped);
    yield* Deferred.await(refused);
    yield* TestClock.adjust("10 seconds");
    expect(yield* Fiber.join(offered)).toBe("word");
  }),
);

it.effect("renews early after a restart with browsers alone", () =>
  Effect.gen(function* () {
    const start = Date.UTC(2027, 0, 1);
    yield* TestClock.setTime(start);
    const expiresAt = start + Duration.toMillis(Duration.days(1));
    // A relay that knows this computer, and says until when as its line comes in.
    const relay = yield* Effect.acquireRelease(
      Effect.callback<NodeWS.WebSocketServer>((resume) => {
        const made: NodeWS.WebSocketServer = new NodeWS.WebSocketServer(
          { host: "127.0.0.1", port: 0 },
          () => resume(Effect.succeed(made)),
        );
        made.on("connection", (socket) => socket.send(JSON.stringify({ peer: false, expiresAt })));
      }),
      (made) =>
        Effect.sync(() => {
          for (const socket of made.clients) socket.terminate();
          made.close();
        }),
    );
    const { port } = relay.address() as NodeNet.AddressInfo;
    const renewed = yield* Deferred.make<string>();
    const http = HttpClient.make((request, url) =>
      Deferred.succeed(renewed, url.pathname).pipe(
        Effect.as(
          HttpClientResponse.fromWeb(
            request,
            Response.json({ expiresAt: expiresAt + Duration.toMillis(Duration.days(30)) }),
          ),
        ),
      ),
    );
    const stored = yield* makeComputer("a");
    const context = yield* Layer.build(
      PairRelay.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(ServerSecretStore.ServerSecretStore, stored.secrets),
            Layer.succeed(PairKeys.PairKeys, stored.keys),
            Layer.succeed(HttpClient.HttpClient, http),
          ),
        ),
      ),
    );
    const computer = Context.get(context, PairRelay.PairRelay);
    yield* computer.configure({ on: true, address: `http://127.0.0.1:${port}` });
    const room = { peer: keyHashOf(makeCertificate().publicKey), salt: "a".repeat(22) };
    expect(yield* computer.addGuest("browser", { room, onStream: () => Effect.void })).toBe("in");
    expect(yield* Deferred.isDone(renewed)).toBe(false);
    yield* TestClock.adjust("10 minutes");
    expect(yield* Deferred.await(renewed)).toBe(LINK_REGISTRATION_PATH);
  }),
);

it("takes only an encrypted relay, or one on this computer", () => {
  expect(PairRelay.relayAddress(" https://relay.example/ ")).toBe("https://relay.example");
  expect(PairRelay.relayAddress("http://127.0.0.1:8787")).toBe("http://127.0.0.1:8787");
  for (const address of [
    "relay.example",
    "http://relay.example",
    "https://user:word@relay.example",
    "https://relay.example/path",
    "https://relay.example/?word=x",
  ]) {
    expect(PairRelay.relayAddress(address)).toBeNull();
  }
});

it.live("asks a browser's line at once after a network change, also with no paired computer", () =>
  Effect.gen(function* () {
    const asked = yield* Deferred.make<void>();
    const relay = yield* Effect.acquireRelease(
      Effect.callback<NodeWS.WebSocketServer>((resume) => {
        const made: NodeWS.WebSocketServer = new NodeWS.WebSocketServer(
          { host: "127.0.0.1", port: 0 },
          () => resume(Effect.succeed(made)),
        );
        made.on("connection", (socket) => {
          socket.send(JSON.stringify({ peer: false }));
          socket.on("ping", () => Deferred.doneUnsafe(asked, Effect.void));
        });
      }),
      (made) =>
        Effect.sync(() => {
          for (const socket of made.clients) socket.terminate();
          made.close();
        }),
    );
    const { port } = relay.address() as NodeNet.AddressInfo;
    let addresses = ["127.0.0.1"];
    let looks = 0;
    const timing = { watch: Duration.millis(20), contact: Duration.hours(1) };
    const computer = yield* makeComputer("a", timing, undefined, () => {
      looks += 1;
      return addresses;
    });
    yield* eventually(
      Effect.sync(() => looks),
      (count) => count > 0,
    );
    const line = Context.get(computer.context, PairRelay.PairRelay);
    yield* line.configure({ on: true, address: `http://127.0.0.1:${port}` });
    const room = { peer: keyHashOf(makeCertificate().publicKey), salt: "a".repeat(22) };
    expect(yield* line.addGuest("browser", { room, onStream: () => Effect.void })).toBe("in");
    addresses = ["127.0.0.1", "127.0.0.2"];
    yield* Deferred.await(asked).pipe(Effect.timeout("5 seconds"));
  }),
);
