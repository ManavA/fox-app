import { expect, it } from "@effect/vitest";
import type { LinkIdentity } from "@t3tools/shared/foxLink/client";
import type { BrowserLinkOffer } from "@t3tools/contracts/pairing";
import { nodePlatform } from "@t3tools/fox-link/testkit/device";
import { startWorker } from "@t3tools/fox-link/testkit/localWorker";
import {
  computerHost,
  ComputerTunnel,
  joinComputer,
  JoinRefused,
  RELAY_FILE_MAX_BYTES,
  sendSocketMessage,
  type SocketEvent,
} from "@t3tools/shared/foxLink/browserLink";
import { browserIdentity, makeBrowserKey } from "@t3tools/shared/foxLink/secureChannel";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as BrowserLinks from "./BrowserLinks.ts";
import * as PairDoor from "./PairDoor.ts";
import { eventually, makeComputer } from "./PairedComputers.testkit.ts";
import * as PairRelay from "./PairRelay.ts";

it.live.each([
  { override: undefined, address: "https://relay.foxapp.us", origin: "https://link.foxapp.us" },
  { override: undefined, address: "https://private-relay.example", origin: null },
  {
    override: "https://page.example/pair",
    address: "https://private-relay.example",
    origin: "https://page.example",
  },
  {
    override: "http://localhost:8788/pair",
    address: "https://private-relay.example",
    origin: "http://localhost:8788",
  },
  { override: "http://page.example", address: "https://private-relay.example", origin: null },
  { override: "", address: "https://private-relay.example", origin: null },
])(
  "chooses the browser page for $address with override $override",
  ({ override, address, origin }) =>
    Effect.gen(function* () {
      const services = yield* Layer.build(BrowserLinks.layerPage).pipe(
        Effect.provideService(
          HostProcess.Environment,
          override === undefined ? {} : { FOX_LINK_PAGE_URL: override },
        ),
      );
      const page = Context.get(services, PairRelay.BrowserPage);
      expect(page(address)).toBe(origin);
    }).pipe(Effect.scoped),
);

const PAGE = "https://page.example";
/** Everything that the relay gets to see of the browsers. */
const seen: Array<Buffer | string> = [];
const platform = nodePlatform(seen);

const layerRoutes = Layer.mergeAll(
  HttpRouter.add(
    "POST",
    "/oauth/token",
    Effect.gen(function* () {
      const { text } = yield* HttpServerRequest.HttpServerRequest;
      const auth = yield* EnvironmentAuth.EnvironmentAuth;
      const result = yield* auth.exchangeBootstrapCredentialForAccessToken(yield* text, undefined, {
        deviceType: "mobile",
      });
      return HttpServerResponse.jsonUnsafe(result);
    }).pipe(Effect.orElseSucceed(() => HttpServerResponse.empty({ status: 401 }))),
  ),
  HttpRouter.add(
    "GET",
    "/who",
    Effect.map(HttpServerRequest.HttpServerRequest, ({ headers, remoteAddress }) =>
      HttpServerResponse.jsonUnsafe(
        { headers, address: remoteAddress },
        { headers: { "set-cookie": "a=b" } },
      ),
    ),
  ),
  HttpRouter.add(
    "POST",
    "/upload",
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      return HttpServerResponse.text(String((yield* request.arrayBuffer).byteLength));
    }),
  ),
  HttpRouter.add(
    "GET",
    "/api/assets/:size",
    Effect.map(HttpRouter.params, ({ size }) =>
      HttpServerResponse.uint8Array(new Uint8Array(Number(size)), { contentType: "image/png" }),
    ),
  ),
  HttpRouter.add(
    "GET",
    "/ws",
    Effect.gen(function* () {
      const socket = yield* (yield* HttpServerRequest.HttpServerRequest).upgrade;
      const reader = yield* socket.reader;
      const writer = yield* socket.writer;
      yield* reader.pull.pipe(
        Effect.flatMap((messages) => writer.writeAll(messages)),
        Effect.forever,
        Effect.ignore,
      );
      return HttpServerResponse.empty();
    }).pipe(Effect.scoped),
  ),
);

const WORD = "a-long-enough-word-for-laptop";

const host = Effect.fnUntraced(function* (
  settings?: Record<string, string>,
  sessionsAre: (
    sessions: SessionStore.SessionStore["Service"],
  ) => SessionStore.SessionStore["Service"] = (sessions) => sessions,
) {
  const worker = yield* Effect.acquireDisposable(Effect.promise(() => startWorker(settings)));
  const computer = yield* makeComputer("a").pipe(
    Effect.provideService(PairRelay.BrowserPage, () => PAGE),
  );
  yield* computer.serve(Layer.empty, layerRoutes);
  const links = Context.get(
    yield* Layer.build(BrowserLinks.layer).pipe(
      Effect.provideService(
        SessionStore.SessionStore,
        sessionsAre(Context.get(computer.context, SessionStore.SessionStore)),
      ),
      Effect.provide(computer.context),
      Effect.provideService(PairDoor.MainServer, computer.main),
      Effect.provideService(PairRelay.BrowserPage, () => PAGE),
    ),
    BrowserLinks.BrowserLinks,
  );
  yield* computer.pairs.setRelay({
    on: true,
    address: worker.url,
    ...(settings?.INVITE_LAPTOP === undefined ? {} : { word: Redacted.make(WORD) }),
  });
  const code = yield* computer.auth.createPairingLink({ scopes: ["orchestration:read"] });
  return { worker, computer, links, code };
});
const browser = Effect.promise(async () => browserIdentity(await makeBrowserKey()));
/** Neither an answer within two seconds, which is ample here, nor one that lets it in. */
const staysOut = <A>(run: () => Promise<A>) =>
  Effect.promise(() =>
    run().then(
      () => false,
      () => true,
    ),
  ).pipe(Effect.timeoutOption("2 seconds"), Effect.map(Option.getOrElse(() => true)));

const settings: ReadonlyArray<[string, Record<string, string>]> = [
  ["an open relay", { ACCESS: "open" }],
  ["a relay with registration", { ACCESS: "invite", REGISTRATION: "on" }],
  ["a relay by invitation, with the computer's word", { ACCESS: "invite", INVITE_LAPTOP: WORD }],
];
it.live.each(settings)("lets a browser in through %s", ([, access]) =>
  Effect.gen(function* () {
    const { computer, links, code } = yield* host(access);
    const { way } = yield* links.offer(code.id);
    expect(way?.page).toBe(PAGE);
    const identity = yield* browser;
    const pair = yield* Effect.promise(() =>
      joinComputer({ invitation: way!, identity, platform }),
    );
    // The code is used up, also for whoever saw it.
    const other = yield* browser;
    expect(
      yield* staysOut(() => joinComputer({ invitation: way!, identity: other, platform })),
    ).toBe(true);

    const tunnel = new ComputerTunnel(pair, identity, platform);
    yield* Effect.addFinalizer(() => Effect.sync(() => tunnel.stop()));
    const get = (path: string, init?: RequestInit) =>
      tunnel.fetch(new Request(`https://computer.invalid${path}`, init));
    const who = yield* Effect.promise(() =>
      get("/who", { headers: { "x-forwarded-for": "127.0.0.1", "x-kept": "yes" } }),
    );
    expect(who.headers.get("set-cookie")).toBeNull();
    const shown = (yield* Effect.promise(() => who.json())) as { headers: Record<string, string> };
    expect(shown.headers["x-kept"]).toBe("yes");
    expect(shown.headers["x-forwarded-for"]).toBeUndefined();
    // A key proof names the address that the browser used.
    expect(shown.headers.host).toBe(computerHost(pair.computer));
    expect(shown.headers["x-forwarded-proto"]).toBe("https");
    expect(JSON.stringify(shown)).not.toContain("127.0.0.1");

    const picture = yield* Effect.promise(() => get("/api/assets/200000"));
    expect(picture.headers.get("content-type")).toBe("image/png");
    expect((yield* Effect.promise(() => picture.arrayBuffer())).byteLength).toBe(200_000);
    const tooLarge = yield* Effect.promise(() => get(`/api/assets/${RELAY_FILE_MAX_BYTES + 1}`));
    expect(tooLarge.status).toBe(413);
    const upload = (size: number) =>
      get("/upload", { method: "POST", body: new Uint8Array(size) }).then((sent) => sent.text());
    expect(yield* Effect.promise(() => upload(200_000))).toBe("200000");
    const refused = upload(RELAY_FILE_MAX_BYTES + 1).then(
      () => false,
      () => true,
    );
    expect(yield* Effect.promise(() => refused)).toBe(true);

    const events: Array<SocketEvent> = [];
    const socket = yield* Effect.promise(() => tunnel.socket("/ws", (event) => events.push(event)));
    const over = socket.read().then(
      () => true,
      () => true,
    );
    const long = "ä".repeat(300_000);
    yield* Effect.promise(() => sendSocketMessage(socket.channel, long));
    yield* eventually(
      Effect.sync(() => events.length),
      (count) => count === 1,
    );
    expect(events[0]).toEqual({ data: long });

    const signedIn = yield* Effect.promise(() =>
      get("/oauth/token", { method: "POST", body: code.credential }),
    );
    expect(signedIn.status).toBe(200);
    const relayed = Buffer.concat(seen.map((message) => Buffer.from(message))).toString("latin1");
    for (const secret of [code.credential, way!.secret, pair.secret, "oauth/token", WORD]) {
      expect(relayed).not.toContain(secret);
    }
    const [session] = yield* computer.auth.listSessions();
    // Taking the device away in the list ends its open connection and its way back.
    yield* computer.auth.revokeSession(session!.sessionId);
    expect(yield* Effect.promise(() => over).pipe(Effect.timeout("10 seconds"))).toBe(true);
    expect(yield* staysOut(() => get("/who"))).toBe(true);
  }),
);

it.live("withdraws the way with its code, and offers none while the relay is off", () =>
  Effect.gen(function* () {
    const { computer, links, code } = yield* host();
    const { way } = yield* links.offer(code.id);
    yield* computer.auth.revokePairingLink(code.id);
    const identity = yield* browser;
    expect(yield* staysOut(() => joinComputer({ invitation: way!, identity, platform }))).toBe(
      true,
    );
    expect((yield* links.offer(code.id)).way).toBeNull();
    yield* computer.until(({ relay }) => relay?.on === true && relay.browserPage === true);
    yield* computer.pairs.setRelay({ on: false });
    const next = yield* computer.auth.createPairingLink();
    expect(yield* links.offer(next.id)).toEqual({ way: null, why: "off" });
  }),
);

type Way = NonNullable<BrowserLinkOffer["way"]>;
const joins = (way: Way, identity: LinkIdentity) =>
  Effect.promise(() =>
    joinComputer({ invitation: way, identity, platform }).catch((cause: unknown) =>
      cause instanceof JoinRefused ? cause.why : "failed",
    ),
  );
type Host = Effect.Success<ReturnType<typeof host>>;
const scan = Effect.fnUntraced(function* ({ computer, links }: Host, identity: LinkIdentity) {
  const code = yield* computer.auth.createPairingLink({ scopes: ["orchestration:read"] });
  const pair = yield* joins((yield* links.offer(code.id)).way!, identity);
  if (typeof pair === "string") return yield* Effect.die(pair);
  const tunnel = new ComputerTunnel(pair, identity, platform);
  yield* Effect.addFinalizer(() => Effect.sync(() => tunnel.stop()));
  const ask = (path: string, init?: RequestInit) =>
    Effect.promise(() =>
      tunnel.fetch(new Request(`https://computer.invalid${path}`, init)).then(
        ({ status }) => status,
        () => "away",
      ),
    );
  return { ask, signIn: ask("/oauth/token", { method: "POST", body: code.credential }) };
});

it.live("puts a browser that scans again in place of itself, once it has signed in", () =>
  Effect.gen(function* () {
    const at = yield* host();
    const identity = yield* browser;
    const first = yield* scan(at, identity);
    expect(yield* first.signIn).toBe(200);
    const before = yield* at.computer.auth.listSessions();
    const second = yield* scan(at, identity);
    // Whoever cancels now keeps what worked.
    expect(yield* first.ask("/who")).toBe(200);
    expect(yield* second.signIn).toBe(200);
    expect(yield* second.ask("/who")).toBe(200);
    const after = yield* at.computer.auth.listSessions();
    expect(after).toHaveLength(1);
    expect(after[0]!.sessionId).not.toBe(before[0]!.sessionId);
    const old = yield* first.ask("/who").pipe(Effect.timeoutOption("2 seconds"));
    expect(Option.getOrElse(old, () => "away")).toBe("away");
  }),
);

it.live("keeps a browser while its session cannot be read", () =>
  Effect.gen(function* () {
    const at = yield* host(undefined, (sessions) => ({
      ...sessions,
      verifyActive: (sessionId) =>
        Effect.fail(
          new SessionStore.SessionCredentialVerificationError({ sessionId, cause: "busy" }),
        ),
    }));
    const phone = yield* scan(at, yield* browser);
    expect(yield* phone.signIn).toBe(200);
    expect(yield* phone.ask("/who")).toBe(200);
  }),
);

it.live("keeps a code whose room the relay does not open, and says why", () =>
  Effect.gen(function* () {
    const at = yield* host();
    // Ten new rooms a day: one for all codes and nine for browsers.
    for (let count = 0; count < 9; count++) {
      yield* at.links.offer((yield* at.computer.auth.createPairingLink()).id);
      yield* scan(at, yield* browser);
    }
    const { way } = yield* at.links.offer(at.code.id);
    expect(yield* joins(way!, yield* browser)).toBe("limit");
    expect(yield* at.links.progress(at.code.id).pipe(Stream.runHead)).toEqual(
      Option.some("waiting"),
    );
  }),
);

it.live("gives the key that has a code the same answer again, and tells others it is used", () =>
  Effect.gen(function* () {
    const { links, code } = yield* host();
    const { way } = yield* links.offer(code.id);
    const identity = yield* browser;
    const pair = yield* joins(way!, identity);
    expect(pair).toHaveProperty("secret");
    expect(yield* joins(way!, identity)).toEqual(pair);
    expect(yield* joins(way!, yield* browser)).toBe("used");
    expect(yield* links.progress(code.id).pipe(Stream.runHead)).toEqual(Option.some("used"));
  }),
);

it.live("says that the relay wants an invite word", () =>
  Effect.gen(function* () {
    const { links, code } = yield* host({ ACCESS: "invite" });
    expect(yield* links.offer(code.id)).toEqual({ way: null, why: "word" });
  }),
);

it.live("says that the relay has reached its registration limit", () =>
  Effect.gen(function* () {
    const today = yield* DateTime.now;
    const reset = DateTime.startOf(DateTime.add(today, { days: 1 }), "day");
    const { computer, links, code } = yield* host({
      ACCESS: "invite",
      REGISTRATION: "on",
      DAILY_REGISTRATIONS: "0",
    });
    expect(yield* links.offer(code.id)).toEqual({ way: null, why: "limit" });
    const next = yield* computer.auth.createPairingLink();
    expect(yield* links.offer(next.id)).toEqual({ way: null, why: "limit" });
    const { relay } = yield* computer.until(({ relay }) => relay?.state === "paused");
    expect(relay?.until).toEqual(reset);
  }),
);
