import { expect, it } from "@effect/vitest";
import * as NodeDgram from "node:dgram";
import * as NodeNet from "node:net";
import * as NodeTls from "node:tls";
import type { NearbyComputer } from "@t3tools/contracts/pairing";
import { socketPair } from "@t3tools/fox-link/testkit/directStreams";
import { tlsOver } from "@t3tools/shared/foxLink/nodeStream";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import * as PairClient from "./PairClient.ts";
import { MacLocalNetwork } from "./macLocalNetwork.ts";
import * as PairDoor from "./PairDoor.ts";
import * as PairRoutes from "./PairRoutes.ts";
import { makeCertificate, type PairIdentity } from "./pairCertificate.ts";
import { codeKey, proofOf } from "./pairProof.ts";
import {
  eventually,
  layerPairNetwork,
  makeComputer,
  pairComputers,
  type TestComputer,
} from "./PairedComputers.testkit.ts";

const wrongCode = "222222222222";
const portOf = (address: string) => Number(address.split(":")[1]);

const showCode = Effect.fn(function* (computer: TestComputer) {
  yield* computer.pairs.showCode;
  return yield* computer.step("code");
});

/** A device on the same network with a key of its own. */
const stranger = (address: string) => {
  const identity = makeCertificate();
  return {
    identity,
    ask: (path: string, body: unknown = {}, method = "POST") =>
      PairClient.request({
        identity,
        via: PairClient.tcp("127.0.0.1", portOf(address)),
        path,
        body,
        method,
      }),
  };
};

it.live("pairs two computers once both people agree, at the access the second one allows", () =>
  Effect.gen(function* () {
    const a = yield* makeComputer("a");
    const b = yield* makeComputer("b");
    const shown = yield* showCode(a);
    yield* b.pairs.join({ code: shown.code.toLowerCase(), address: shown.addresses[0]! });

    const atB = yield* b.step("confirm");
    const atA = yield* a.step("confirm");
    expect(atA.digits).toBe(atB.digits);
    expect([atA.other.label, atB.other.label]).toEqual(["Computer b", "Computer a"]);
    expect(yield* a.keys.list).toEqual([]);

    // The computer that showed the code decides last, once it knows what was asked.
    expect((yield* Effect.flip(a.pairs.confirm("memory"))).reason).toBe("busy");
    yield* b.pairs.confirm("workers");
    yield* a.until(({ step }) => step.step === "confirm" && step.asked === "workers");
    expect(yield* a.keys.list).toEqual([]);
    expect((yield* Effect.flip(a.pairs.confirm("full-access"))).reason).toBe("busy");
    yield* a.pairs.confirm("memory");
    yield* b.step("paired");

    const { computers } = yield* a.until(({ computers }) => computers[0]?.status === "on");
    expect(computers).toMatchObject([{ label: "Computer b", access: "memory" }]);
    expect(
      (yield* b.until(({ computers }) => computers[0]?.status === "on")).computers,
    ).toMatchObject([{ label: "Computer a", access: "memory", theirAccess: "memory" }]);
    // The code is spent.
    expect((yield* stranger(shown.addresses[0]!).ask("/api/pair/hello")).status).toBe(403);
  }),
);

it.live("saves nothing when either person says no", () =>
  Effect.gen(function* () {
    const a = yield* makeComputer("a");
    const b = yield* makeComputer("b");
    for (const [declines, hears] of [
      [a, b],
      [b, a],
    ] as const) {
      const shown = yield* showCode(a);
      yield* b.pairs.join({ code: shown.code, address: shown.addresses[0]! });
      yield* b.pairs.confirm("workers");
      yield* a.until(({ step }) => step.step === "confirm" && step.asked !== null);
      yield* declines.pairs.cancel;
      expect((yield* hears.step("failed")).reason).toBe("declined");
      expect([...(yield* a.keys.list), ...(yield* b.keys.list)]).toEqual([]);
      yield* hears.pairs.cancel;
    }
  }),
);

it.live("ends the code at the fifth wrong try, after its time, and after one use", () =>
  Effect.gen(function* () {
    const a = yield* makeComputer("a");
    const b = yield* makeComputer("b");
    const shown = yield* showCode(a);
    const join = (code: string) =>
      Effect.flip(b.pairs.join({ code, address: shown.addresses[0]! }));
    for (const triesLeft of [4, 3, 2, 1]) {
      expect(yield* join(wrongCode)).toMatchObject({ reason: "wrong_code", triesLeft });
    }
    expect((yield* join(wrongCode)).reason).toBe("code_ended");
    expect((yield* join(shown.code)).reason).toBe("code_ended");

    // Another device still has its own tries, but new keys do not make new tries without end.
    for (let index = 0; index < 15; index += 1) {
      yield* stranger(shown.addresses[0]!).ask("/api/pair/join", {
        computer: { environmentId: "x", label: "x", os: "linux", version: "1" },
        nonce: "n",
        proof: "p",
      });
    }
    expect((yield* a.step("failed")).reason).toBe("code_ended");
    expect((yield* join(shown.code)).reason).toBe("unreachable");

    const late = yield* makeComputer("late", { code: Duration.millis(1) });
    yield* late.pairs.showCode;
    expect((yield* late.step("failed")).reason).toBe("code_ended");
    expect(yield* late.door.port).toBeNull();
  }),
);

it.live("refuses a device between the two that passes the messages on", () =>
  Effect.gen(function* () {
    const a = yield* makeComputer("a");
    const shown = yield* showCode(a);
    const b = makeCertificate();
    const middle = stranger(shown.addresses[0]!);
    const hello = yield* middle.ask("/api/pair/hello");
    const { salt, nonce } = hello.body as { readonly salt: string; readonly nonce: string };
    // B knows the code, but the connection it proves is the one to the device in the middle.
    const key = yield* codeKey(shown.code, salt);
    const proof = proofOf(key, "join", {
      host: middle.identity.fingerprint,
      joiner: b.fingerprint,
      hostNonce: nonce,
      joinerNonce: "n",
    });
    const answer = yield* middle.ask("/api/pair/join", {
      nonce: "n",
      proof,
      computer: { environmentId: "b", label: "B", os: "linux", version: "1" },
    });
    expect(answer).toMatchObject({ status: 403, body: { error: "wrong_code" } });

    // The same request is good when both ends see the same connection.
    const direct = proofOf(key, "join", {
      host: hello.fingerprint,
      joiner: middle.identity.fingerprint,
      hostNonce: nonce,
      joinerNonce: "n",
    });
    const joined = yield* middle.ask("/api/pair/join", {
      nonce: "n",
      proof: direct,
      computer: { environmentId: "b", label: "B", os: "linux", version: "1" },
    });
    expect(joined.status).toBe(200);
    // Only the key that joined can go on.
    const third = stranger(shown.addresses[0]!);
    for (const path of ["confirm", "result", "cancel"]) {
      const { status } = yield* third.ask(`/api/pair/${path}`, { access: "full-access" });
      expect(status, path).toBe(403);
    }
    expect(yield* a.step("confirm")).toMatchObject({ asked: null });
  }),
);

it.live("serves a limited number of connections from one address", () =>
  Effect.gen(function* () {
    const a = yield* makeComputer("a");
    const shown = yield* showCode(a);
    const port = portOf(shown.addresses[0]!);
    const connect = Effect.acquireRelease(
      Effect.sync(() => NodeNet.connect({ host: "127.0.0.1", port }).on("error", () => undefined)),
      (socket) => Effect.sync(() => socket.destroy()),
    );
    const held = yield* Effect.replicateEffect(connect, 16);
    yield* Effect.forEach(held, (socket) =>
      Effect.callback<void>((resume) => {
        if (!socket.connecting) return resume(Effect.void);
        socket.once("connect", () => resume(Effect.void));
      }),
    );
    expect((yield* Effect.flip(stranger(shown.addresses[0]!).ask("/api/pair/hello"))).reason).toBe(
      "unreachable",
    );
  }),
);

it.live("keeps the door shut without a pairing, and opens nothing but pairing to a stranger", () =>
  Effect.gen(function* () {
    const a = yield* makeComputer("a");
    const b = yield* makeComputer("b");
    expect(yield* a.door.port).toBeNull();
    const shown = yield* showCode(a);
    const device = stranger(shown.addresses[0]!);
    for (const path of [
      "/mcp",
      "/",
      "/.well-known/t3/environment",
      "/api/pair/remove",
      "/api/pair/result",
    ]) {
      expect((yield* device.ask(path)).status, path).toBe(403);
    }
    expect((yield* device.ask("/api/pair/hello", { filler: "x".repeat(20_000) })).status).toBe(413);
    expect((yield* device.ask("/api/pair/join", { proof: 1 })).status).toBe(400);
    yield* a.pairs.cancel;
    expect(yield* a.door.port).toBeNull();

    yield* pairComputers(a, b, { asked: "memory" });
    const port = yield* a.door.port;
    expect((yield* stranger(`127.0.0.1:${port}`).ask("/api/pair/hello")).status).toBe(403);
    // No certificate at all.
    const bare = yield* Effect.callback<string>((resume) => {
      const socket = NodeTls.connect({ host: "127.0.0.1", port: port!, rejectUnauthorized: false });
      let text = "";
      socket.on("error", () => undefined);
      socket.on("data", (chunk: Buffer) => (text += chunk.toString()));
      socket.on("close", () => resume(Effect.succeed(text)));
      socket.write(
        "POST /api/pair/hello HTTP/1.1\r\nHost: a\r\nConnection: close\r\nContent-Length: 2\r\n\r\n{}",
      );
    });
    expect(bare).toContain("403");
  }),
);

it.live(
  "trusts only the saved key, and says when the other one no longer knows this computer",
  () =>
    Effect.gen(function* () {
      const a = yield* makeComputer("a");
      const b = yield* makeComputer("b");
      yield* pairComputers(a, b, { asked: "memory" });
      const paired = (yield* b.keys.list)[0]!;
      const impostor = yield* makeComputer("impostor");
      const shown = yield* showCode(impostor);
      const reached = yield* PairClient.request({
        identity: yield* b.keys.identity,
        via: PairClient.tcp("127.0.0.1", portOf(shown.addresses[0]!)),
        path: "/api/pair/hello",
        body: {},
        expected: paired.fingerprint,
      }).pipe(Effect.flip);
      expect(reached.reason).toBe("other_key");

      const port = yield* a.door.port;
      expect(yield* a.pairs.remove(b.id)).toEqual({ toldThere: true });
      yield* b.until(({ computers }) => computers.length === 0);
      expect(yield* a.keys.list).toEqual([]);
      expect(yield* a.door.port).toBeNull();
      expect(port).not.toBeNull();
    }),
);

it.live("finds a computer again soon after it restarted, without being asked", () =>
  Effect.gen(function* () {
    const other = yield* makeComputer("a");
    const here = yield* makeComputer("b", { watch: Duration.millis(50) });
    yield* pairComputers(other, here, { asked: "memory" });
    yield* here.until(({ computers }) => computers[0]?.status === "on");
    const { addresses } = (yield* here.keys.list)[0]!;
    yield* here.keys.setAddresses(other.id, ["127.0.0.1:1"]);
    yield* here.pairs.refresh;
    yield* here.until(({ computers }) => computers[0]?.status === "off");
    yield* here.keys.setAddresses(other.id, addresses);
    yield* here
      .until(({ computers }) => computers[0]?.status === "on")
      .pipe(Effect.timeout("5 seconds"));
  }),
);

it.live("calls a computer on as soon as work reaches it", () =>
  Effect.gen(function* () {
    const other = yield* makeComputer("a");
    const here = yield* makeComputer("b");
    yield* other.serve(Layer.empty);
    yield* pairComputers(other, here, { asked: "workers" });
    yield* eventually(here.links.list, (links) => links[0]?.status === "reachable");
    const { addresses, fingerprint } = (yield* here.keys.list)[0]!;
    yield* here.keys.setAddresses(other.id, ["127.0.0.1:1"]);
    yield* here.pairs.refresh;
    yield* here.until(({ computers }) => computers[0]?.status === "off");
    yield* here.keys.setAddresses(other.id, addresses);
    // A restart there ends the open connections too.
    yield* Context.get(here.context, PairRoutes.PairRoutes).drop(fingerprint);
    yield* here.links.list;
    yield* here
      .until(({ computers }) => computers[0]?.status === "on")
      .pipe(Effect.timeout("5 seconds"));
  }),
);

/** `other` reaches `here`, but gives an address at which nobody answers. */
const pairOneWay = Effect.fn("pairOneWay")(function* () {
  const here = yield* makeComputer("a", {
    contact: Duration.seconds(1),
    watch: Duration.millis(50),
  });
  const scope = yield* Scope.make();
  const other = yield* makeComputer(
    "b",
    { contact: Duration.millis(100), watch: Duration.millis(50) },
    undefined,
    () => ["127.0.0.2"],
  ).pipe(Scope.provide(scope));
  yield* pairComputers(here, other, { asked: "memory" });
  return { here, other, shutDown: Scope.close(scope, Exit.void) };
});

it.live("keeps a computer on that reaches this one, though this one cannot reach it", () =>
  Effect.gen(function* () {
    const { here, shutDown } = yield* pairOneWay();
    yield* here.until(({ computers }) => computers[0]?.status === "on");
    for (let tries = 0; tries < 5; tries++) {
      yield* here.pairs.refresh;
      const { computers } = yield* here.until(() => true);
      expect(computers[0]?.status).toBe("on");
    }
    yield* here
      .until(({ computers }) => computers[0]?.oneWay === true)
      .pipe(Effect.timeout("5 seconds"));
    yield* shutDown;
    const { computers } = yield* here
      .until(({ computers: [computer] }) => computer?.status === "off")
      .pipe(Effect.timeout("5 seconds"));
    expect(computers[0]?.oneWay).toBeUndefined();
  }),
);

it.live("says that macOS seems to block the local network, until it lets Fox through", () =>
  Effect.gen(function* () {
    let blocked = true;
    const asked: Array<ReadonlyArray<string>> = [];
    const other = yield* makeComputer("a");
    const here = yield* makeComputer("b").pipe(
      Effect.provideService(MacLocalNetwork, (addresses) =>
        Effect.sync(() => {
          asked.push(addresses);
          return blocked;
        }),
      ),
    );
    yield* pairComputers(other, here, { asked: "memory" });
    yield* here.until(({ computers }) => computers[0]?.status === "on");
    const { addresses } = (yield* here.keys.list)[0]!;
    yield* here.keys.setAddresses(other.id, ["127.0.0.1:1"]);
    yield* here.pairs.refresh;
    yield* here.until(({ computers }) => computers[0]?.localNetworkBlocked === true);
    expect(asked[0]).toEqual(["127.0.0.1:1"]);
    blocked = false;
    yield* here.pairs.refresh;
    yield* here.until(({ computers }) => computers[0]?.localNetworkBlocked === undefined);
    blocked = true;
    yield* here.keys.setAddresses(other.id, addresses);
    yield* here.pairs.refresh;
    const { computers } = yield* here.until(({ computers: [known] }) => known?.status === "on");
    expect(computers[0]?.localNetworkBlocked).toBeUndefined();
    const failure = yield* here.pairs
      .join({ code: "K7QF2M9XR4TD", address: "127.0.0.1:1" })
      .pipe(Effect.flip);
    expect(failure.reason).toBe("local_network");
  }),
);

it.live("ends a removed computer's access while it is off, and tells it later", () =>
  Effect.gen(function* () {
    const a = yield* makeComputer("a");
    const b = yield* makeComputer("b");
    const c = yield* makeComputer("c");
    yield* pairComputers(a, b, { asked: "workers" });
    yield* pairComputers(a, c, { asked: "memory" });
    const { fingerprint } = (yield* a.keys.list).find(
      ({ environmentId }) => environmentId === b.id,
    )!;
    const sql = Context.get(b.context, SqlClient.SqlClient);
    yield* a.keys.setAddresses(b.id, []);
    expect(yield* a.pairs.remove(b.id)).toEqual({ toldThere: false });
    expect((yield* a.keys.list).some((row) => row.fingerprint === fingerprint)).toBe(false);
    yield* b.pairs.refresh;
    yield* b.until(({ computers }) => computers[0]?.status === "removed");
    expect(yield* sql`SELECT environment_id FROM paired_computers`).toHaveLength(1);
  }),
);

it.live("changes what the other may do, and tells it", () =>
  Effect.gen(function* () {
    const a = yield* makeComputer("a");
    const b = yield* makeComputer("b");
    yield* pairComputers(a, b, { asked: "memory" });
    yield* a.pairs.setAccess(b.id, "workers");
    const { computers } = yield* b.until(
      ({ computers }) => computers[0]?.theirAccess === "workers",
    );
    expect(computers[0]?.access).toBe("memory");
  }),
);

it.live("keeps its key in a file only the owner can read", () =>
  Effect.gen(function* () {
    const a = yield* makeComputer("a");
    const first = yield* a.keys.identity;
    const { secretsDir } = Context.get(a.context, ServerConfig.ServerConfig);
    const file = Context.get(a.context, Path.Path).join(secretsDir, "pair-key.bin");
    const { mode } = yield* Context.get(a.context, FileSystem.FileSystem).stat(file);
    expect(mode & 0o777).toBe(0o600);
    expect((yield* a.keys.identity).fingerprint).toBe(first.fingerprint);
  }),
);

it.live("finds a computer on the same network while it shows a code, and only then", () =>
  Effect.gen(function* () {
    const a = yield* makeComputer("a");
    const b = yield* makeComputer("b");
    const seen = yield* SubscriptionRef.make<ReadonlyArray<NearbyComputer>>([]);
    const looking = yield* b.pairs.nearby.pipe(
      Stream.runForEach((computers) => SubscriptionRef.set(seen, computers)),
      Effect.forkScoped,
    );
    const until = (matches: (computers: ReadonlyArray<NearbyComputer>) => boolean) =>
      SubscriptionRef.changes(seen).pipe(Stream.filter(matches), Stream.runHead);
    const shown = yield* showCode(a);
    yield* until((computers) => computers.length === 1);
    expect(yield* SubscriptionRef.get(seen)).toMatchObject([
      { computer: { label: "Computer a" }, address: shown.addresses[0] },
    ]);
    expect(JSON.stringify(yield* SubscriptionRef.get(seen))).not.toContain(shown.code);
    yield* a.pairs.cancel;
    yield* until((computers) => computers.length === 0);
    yield* Fiber.interrupt(looking);
  }),
);

it.live("ignores messages that are not from a computer that shows a code", () =>
  Effect.gen(function* () {
    const a = yield* makeComputer("a");
    const b = yield* makeComputer("b");
    const looking = yield* b.pairs.nearby.pipe(
      Stream.filter((computers) => computers.length > 0),
      Stream.runHead,
      Effect.forkScoped,
    );
    const { computer } = (yield* showCode(a), { computer: { environmentId: "x", os: "linux" } });
    const socket = NodeDgram.createSocket({ type: "udp4", reuseAddr: true });
    yield* Effect.addFinalizer(() => Effect.sync(() => socket.close()));
    const { group } = yield* Effect.map(PairDoor.PairNetwork, (network) => network).pipe(
      Effect.provide(layerPairNetwork),
    );
    for (const message of [
      "{",
      JSON.stringify({ pairing: 1, computer, port: 1 }),
      JSON.stringify({ pairing: 1, computer: { ...computer, label: "L", version: "1" }, port: 0 }),
      "x".repeat(3000),
    ]) {
      socket.send(message, group.port, group.address);
    }
    const first = Option.getOrThrow(yield* Fiber.join(looking));
    expect(first.map(({ computer }) => computer.label)).toEqual(["Computer a"]);
  }),
);

it.live("speaks the same over the relay, but only with the key of the pair it is for", () =>
  Effect.gen(function* () {
    const a = yield* makeComputer("a");
    const b = yield* makeComputer("b");
    yield* pairComputers(a, b, { asked: "memory" });
    const { fingerprint } = (yield* b.keys.list)[0]!;
    const own = yield* b.keys.identity;
    const overStream = (identity: PairIdentity, expected: string, path = "memory") => {
      const [near, far] = socketPair();
      return Effect.andThen(
        a.door.accept(far, own.fingerprint),
        PairClient.request({
          identity,
          via: (secure) => tlsOver(near, secure),
          path: `/api/pair/${path}`,
          body: {},
          expected,
        }),
      );
    };
    const refused = { status: 403, body: { error: "not_paired" } };
    expect(yield* overStream(own, fingerprint)).not.toMatchObject(refused);
    // A code is on show: this computer gets nothing of it, and nobody else as far as asking.
    yield* a.pairs.showCode;
    for (const path of ["hello", "join", "confirm", "result", "cancel"]) {
      expect(yield* overStream(own, fingerprint, path)).toMatchObject(refused);
    }
    const stranger = overStream(makeCertificate(), fingerprint);
    expect((yield* Effect.flip(stranger)).reason).toBe("unreachable");
    const wrongKey = overStream(own, makeCertificate().fingerprint);
    expect((yield* Effect.flip(wrongKey)).reason).toBe("other_key");
  }),
);

it.live("keeps the other key's hash and one secret that only the two know", () =>
  Effect.gen(function* () {
    const a = yield* makeComputer("a");
    const b = yield* makeComputer("b");
    yield* pairComputers(a, b, { asked: "memory" });
    const row = (yield* a.keys.list)[0]!;
    const first = yield* a.keys.pairSecret(row.fingerprint);
    expect(Option.getOrThrow(first)).toHaveLength(32);
    expect(yield* b.keys.pairSecret((yield* b.keys.list)[0]!.fingerprint)).toEqual(first);
    expect(row.keyHash).toBe((yield* b.keys.identity).keyHash);
    yield* a.pairs.remove(b.id);
    expect(Option.isNone(yield* a.keys.pairSecret(row.fingerprint))).toBe(true);
    yield* pairComputers(a, b, { asked: "memory" });
    expect(yield* a.keys.pairSecret(row.fingerprint)).not.toEqual(first);
  }),
);

it.live("drops a connection that never finishes its request", () =>
  Effect.gen(function* () {
    const a = yield* makeComputer("a");
    const shown = yield* showCode(a);
    const dial = () => {
      const near = NodeNet.connect(portOf(shown.addresses[0]!), "127.0.0.1");
      near.on("error", () => undefined);
      const closed = Effect.callback<void>((resume) => {
        if (near.destroyed) return resume(Effect.void);
        near.once("close", () => resume(Effect.void));
      });
      return { near, closed };
    };
    const silent = dial();
    const slow = dial();
    const { key, certificate } = makeCertificate();
    const socket = NodeTls.connect({
      socket: slow.near,
      key,
      cert: certificate,
      rejectUnauthorized: false,
    });
    socket.on("error", () => undefined);
    socket.on("secureConnect", () => socket.write("POST /api/pair/hello HTTP/1.1\r\n"));
    yield* Effect.all([silent.closed, slow.closed]);
  }),
);
