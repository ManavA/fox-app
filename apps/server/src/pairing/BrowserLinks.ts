// oxlint-disable-next-line effecttsgo/node-builtin-import -- It speaks to the main server over streams in memory.
import * as NodeHttp from "node:http";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- The two ends of such a stream.
import * as NodeStream from "node:stream";

import * as NodeWS from "@effect/platform-node/NodeWS";
import { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import type { BrowserLinkOffer } from "@t3tools/contracts/pairing";
import {
  computerHost,
  newLinkSecret,
  pairRoomOf,
  readSocket,
  RELAY_FILE_MAX_BYTES,
  RELAY_FILE_PATH,
  receiveJson,
  sendJson,
  sendSocketClose,
  sendSocketMessage,
} from "@t3tools/shared/foxLink/browserLink";
import type { ByteStream } from "@t3tools/shared/foxLink/client";
import { fromBase64Url, linkCodeRoom, linkKeyId } from "@t3tools/shared/foxLink/protocol";
import { secureChannel, type SecureChannel } from "@t3tools/shared/foxLink/secureChannel";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as HostProcess from "@t3tools/shared/HostProcess";

import * as PairingGrantStore from "../auth/PairingGrantStore.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import { forkParked } from "../serverActivation.ts";
import { isProxyHeader, MainServer } from "./PairDoor.ts";
import * as PairKeys from "./PairKeys.ts";
import * as PairRelay from "./PairRelay.ts";
import { signRaw } from "./pairCertificate.ts";

const SECRET = "browser-links";
const MAX_BROWSERS = 20;
/** A browser that joined and never signed in is forgotten after this. */
const UNUSED_KEPT = Duration.toMillis(Duration.minutes(10));
const TIDY_EVERY = Duration.minutes(5);
const MAX_MESSAGE_BYTES = 32 * 1024 * 1024;
const MAX_TOKEN_ANSWER_BYTES = 64 * 1024;
const TOKEN_PATH = "/oauth/token";
/** Of the connection from the browser to the relay, or rewritten below. */
const HOP_HEADERS = new Set([
  "connection",
  "host",
  "keep-alive",
  "origin",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

const Browser = Schema.Struct({
  /** The hash of the browser's key. */
  peer: Schema.String,
  secret: Schema.String,
  at: Schema.Int,
  /** The sign-in it got with its code; null until then. */
  sessionId: Schema.NullOr(AuthSessionId),
});
type Browser = typeof Browser.Type;
const Stored = Schema.fromJsonString(Schema.Array(Browser));
const decodeSignIn = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Struct({ access_token: Schema.String })),
);
const encodeStored = Schema.encodeEffect(Stored);
const decodeStored = Schema.decodeUnknownEffect(Stored);

export class BrowserLinks extends Context.Service<
  BrowserLinks,
  {
    /** A way through the relay for the device that gets this pairing code. */
    readonly offer: (pairingLinkId: string) => Effect.Effect<BrowserLinkOffer>;
  }
>()("t3/pairing/BrowserLinks") {}

const make = Effect.gen(function* () {
  const relay = yield* PairRelay.PairRelay;
  const keys = yield* PairKeys.PairKeys;
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const sessions = yield* SessionStore.SessionStore;
  const grants = yield* PairingGrantStore.PairingGrantStore;
  const mainServer = yield* MainServer;
  const page = yield* PairRelay.BrowserPage;
  const context = yield* Effect.context<never>();
  const runFork = Effect.runForkWith(context);
  const runPromise = Effect.runPromiseWith(context);
  const lock = yield* Semaphore.make(1);
  /** Codes on show, by the id of their pairing link. */
  const offers = new Map<string, string>();
  /** Streams of each browser, so that taking its access away ends them. */
  const open = new Map<string, Set<ByteStream>>();

  let browsers: ReadonlyArray<Browser> = yield* secrets.get(SECRET).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.succeed([]),
        onSome: (saved) => decodeStored(new TextDecoder().decode(saved)),
      }),
    ),
    // The cause could show a secret.
    Effect.tapError(() => Effect.logWarning("The browsers of the relay could not be read.")),
    Effect.orElseSucceed(() => []),
  );
  const save = (next: ReadonlyArray<Browser>) =>
    encodeStored(next).pipe(
      Effect.flatMap((text) => secrets.set(SECRET, new TextEncoder().encode(text))),
      Effect.tap(() => Effect.sync(() => void (browsers = next))),
    );

  const identity = Effect.map(keys.identity, (own) => ({
    publicKey: own.publicKey,
    sign: async (data: Uint8Array) => new Uint8Array(signRaw(own, data)),
  }));
  const roomOf = ({ peer, secret }: Browser) => pairRoomOf(peer, fromBase64Url(secret)!);
  const guestOf = (browser: Browser): PairRelay.RelayGuest => ({
    room: roomOf(browser),
    onStream: (stream) => serve(browser, stream),
  });

  const remember = (peer: string, change: Partial<Browser>) =>
    Effect.suspend(() =>
      save(browsers.map((each) => (each.peer === peer ? { ...each, ...change } : each))),
    ).pipe(lock.withPermits(1));

  /** A connection to the main server that comes from no address, so nothing trusts it for one. */
  const connectMain = () => {
    const main = mainServer();
    if (main === undefined) return null;
    const [near, far] = NodeStream.duplexPair();
    main.emit("connection", far);
    return near;
  };

  const passRequest = async (
    host: string,
    browser: Browser,
    channel: SecureChannel,
    ask: Record<string, unknown>,
  ) => {
    const { method, path, headers } = ask;
    const socket = connectMain();
    if (
      socket === null ||
      typeof method !== "string" ||
      typeof path !== "string" ||
      !path.startsWith("/") ||
      !Array.isArray(headers)
    ) {
      await sendJson(channel, { status: 503, headers: [] });
      return channel.end();
    }
    // Its own address, which the browser signed: the host checks the proof against these two.
    const passed: Record<string, string> = { host, "x-forwarded-proto": "https" };
    for (const [name, value] of headers as ReadonlyArray<[string, string]>) {
      const lower = name.toLowerCase();
      if (!HOP_HEADERS.has(lower) && !isProxyHeader(lower)) passed[lower] = value;
    }
    const request = NodeHttp.request({
      createConnection: () => socket as never,
      method,
      path,
      headers: passed,
    });
    const answered = new Promise<NodeHttp.IncomingMessage>((resolve, reject) => {
      request.once("response", resolve);
      request.once("error", reject);
    });
    const sending = (async () => {
      let sent = 0;
      for (let part = await channel.receive(); part !== null; part = await channel.receive()) {
        sent += part.length;
        if (sent > RELAY_FILE_MAX_BYTES) throw new Error("The upload is too large.");
        if (!request.write(part)) {
          await new Promise<void>((resolve) => void request.once("drain", resolve));
        }
      }
      request.end();
    })();
    sending.catch((cause: Error) => request.destroy(cause));
    try {
      const response = await answered;
      const isFile = path.startsWith(RELAY_FILE_PATH);
      if (isFile && Number(response.headers["content-length"] ?? 0) > RELAY_FILE_MAX_BYTES) {
        await sendJson(channel, { status: 413, headers: [] });
        return await channel.end();
      }
      const shown: Array<[string, string]> = [];
      for (let at = 0; at < response.rawHeaders.length; at += 2) {
        const name = response.rawHeaders[at]!.toLowerCase();
        // The page is on another origin, and only this browser's own stream gets here.
        if (HOP_HEADERS.has(name) || name === "set-cookie") continue;
        shown.push([name, response.rawHeaders[at + 1]!]);
      }
      await sendJson(channel, { status: response.statusCode ?? 502, headers: shown });
      const signsIn = path.split("?", 1)[0] === TOKEN_PATH && response.statusCode === 200;
      const said: Array<Buffer> = [];
      let size = 0;
      for await (const chunk of response as AsyncIterable<Buffer>) {
        size += chunk.length;
        if (isFile && size > RELAY_FILE_MAX_BYTES) return channel.close();
        if (signsIn && size <= MAX_TOKEN_ANSWER_BYTES) said.push(chunk);
        else await channel.send(chunk);
      }
      if (signsIn) {
        const answer = Buffer.concat(said);
        await runPromise(noteSession(browser, answer.toString("utf8")));
        await channel.send(answer);
      }
      await channel.end();
    } finally {
      request.destroy();
    }
  };

  /** Ties the browser to its sign-in before it learns of it, so taking that away ends both. */
  const noteSession = Effect.fnUntraced(function* (browser: Browser, answer: string) {
    const { access_token: token } = yield* decodeSignIn(answer);
    const { sessionId } = yield* sessions.verify(token);
    yield* remember(browser.peer, { sessionId });
    // It may have been taken away before the line above.
    yield* tidy;
  });

  const passSocket = async (host: string, channel: SecureChannel, path: string) => {
    const socket = connectMain();
    if (socket === null || !path.startsWith("/")) return channel.close();
    const main = new NodeWS.WebSocket(`ws://${host}${path}`, {
      headers: { "x-forwarded-proto": "https" },
      createConnection: () => socket as never,
      perMessageDeflate: false,
      maxPayload: MAX_MESSAGE_BYTES,
    });
    await new Promise<void>((resolve, reject) => {
      main.once("open", resolve);
      main.once("error", reject);
      main.once("close", () => reject(new Error("closed")));
    });
    main.on("error", () => main.terminate());
    main.on("message", (data: Buffer, isBinary: boolean) => {
      main.pause();
      sendSocketMessage(channel, isBinary ? data : data.toString("utf8")).then(
        () => main.resume(),
        () => main.terminate(),
      );
    });
    main.on("close", (code, reason) => {
      sendSocketClose(channel, code, reason.toString("utf8"))
        .then(() => channel.end())
        .catch(() => undefined);
    });
    await sendJson(channel, { open: true });
    try {
      await readSocket(channel, MAX_MESSAGE_BYTES, (event) => {
        if ("data" in event) main.send(event.data);
        else main.close();
      });
    } catch {
      main.terminate();
    }
  };

  const serve = Effect.fn("BrowserLinks.serve")(
    function* (browser: Browser, stream: ByteStream) {
      const own = yield* identity;
      const host = computerHost(linkKeyId(own.publicKey));
      const streams = open.get(browser.peer) ?? new Set();
      open.set(browser.peer, streams.add(stream));
      yield* Effect.tryPromise({
        try: async () => {
          const channel = await secureChannel({
            stream,
            role: "computer",
            identity: own,
            secret: fromBase64Url(browser.secret)!,
            peer: browser.peer,
          });
          const ask = await receiveJson(channel);
          if (ask.do === "request") return passRequest(host, browser, channel, ask);
          if (ask.do === "socket" && typeof ask.path === "string") {
            return passSocket(host, channel, ask.path);
          }
          channel.close();
        },
        catch: (cause) => new PairKeys.PairStoreError({ cause }),
      }).pipe(
        Effect.tapError(() => Effect.sync(() => stream.close())),
        Effect.ensuring(Effect.sync(() => streams.delete(stream))),
      );
    },
    (served) => Effect.ignore(served),
  );

  const talk = <A>(run: () => Promise<A>) =>
    Effect.tryPromise({ try: run, catch: (cause) => new PairKeys.PairStoreError({ cause }) });

  /** The browser proved that it saw the code. It gets a secret of its own, and the code is used up. */
  const join = (pairingLinkId: string, secret: string) => (stream: ByteStream) =>
    Effect.gen(function* () {
      const own = yield* identity;
      const channel = yield* talk(() =>
        secureChannel({
          stream,
          role: "computer",
          identity: own,
          secret: fromBase64Url(secret)!,
          peer: null,
        }),
      );
      const ask = yield* talk(() => receiveJson(channel));
      if (ask.do !== "join" || offers.get(pairingLinkId) !== secret) return channel.close();
      offers.delete(pairingLinkId);
      const browser: Browser = {
        peer: linkKeyId(channel.peerKey),
        secret: newLinkSecret(SecureRandom.randomBytesUnsafe),
        at: yield* Clock.currentTimeMillis,
        sessionId: null,
      };
      yield* Effect.suspend(() =>
        save([...browsers.filter(({ peer }) => peer !== browser.peer), browser]),
      ).pipe(lock.withPermits(1));
      yield* relay.addGuest(browser.peer, guestOf(browser));
      yield* talk(async () => {
        await sendJson(channel, { joined: browser.secret });
        await channel.end();
        // Its answer to the end shows that everything arrived.
        await channel.receive().catch(() => null);
      });
      yield* relay.removeGuest(pairingLinkId);
    }).pipe(Effect.ensuring(Effect.sync(() => stream.close())), Effect.ignore);

  const forget = Effect.fnUntraced(function* (browser: Browser) {
    yield* Effect.suspend(() => save(browsers.filter(({ peer }) => peer !== browser.peer))).pipe(
      lock.withPermits(1),
    );
    // Before the line goes, or the browser would take this for a network that is away.
    for (const stream of open.get(browser.peer) ?? []) stream.close();
    open.delete(browser.peer);
    yield* relay.removeGuest(browser.peer);
    yield* relay.leave({ ...roomOf(browser), fingerprint: browser.peer }, Effect.void);
  });
  const withdraw = (pairingLinkId: string) =>
    Effect.suspend(() =>
      offers.delete(pairingLinkId) ? relay.removeGuest(pairingLinkId) : Effect.void,
    );

  /** Forgets each browser whose sign-in is over, and those that never got one. */
  const tidy = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    for (const browser of browsers) {
      const keeps =
        browser.sessionId === null
          ? Effect.succeed(now - browser.at < UNUSED_KEPT)
          : sessions.verifyActive(browser.sessionId).pipe(
              Effect.as(true),
              Effect.orElseSucceed(() => false),
            );
      if (!(yield* keeps)) yield* forget(browser);
    }
  }).pipe(
    Effect.catch((cause) => Effect.logWarning("A browser could not be forgotten", { cause })),
  );

  yield* sessions.streamChanges.pipe(
    Stream.filter(
      (change) =>
        change.type === "clientRemoved" &&
        browsers.some(({ sessionId }) => sessionId === change.sessionId),
    ),
    Stream.runForEach(() => tidy),
    Effect.forkScoped,
  );
  yield* grants.streamChanges.pipe(
    Stream.runForEach((change) =>
      change.type === "pairingLinkRemoved" ? withdraw(change.id) : Effect.void,
    ),
    Effect.forkScoped,
  );
  yield* forkParked(
    tidy.pipe(
      Effect.andThen(
        Effect.suspend(() =>
          Effect.forEach(browsers, (each) => relay.addGuest(each.peer, guestOf(each)), {
            discard: true,
            concurrency: "unbounded",
          }),
        ),
      ),
      Effect.andThen(tidy.pipe(Effect.delay(TIDY_EVERY), Effect.repeat(Schedule.forever))),
    ),
  );

  return BrowserLinks.of({
    offer: Effect.fn("BrowserLinks.offer")(function* (pairingLinkId) {
      const { on, address } = yield* relay.view;
      if (!on || page === null || browsers.length >= MAX_BROWSERS) return { way: null };
      const now = yield* Clock.currentTimeMillis;
      const link = (yield* grants.listActive().pipe(Effect.orElseSucceed(() => []))).find(
        ({ id }) => id === pairingLinkId,
      );
      if (link === undefined) return { way: null };
      const secret = newLinkSecret(SecureRandom.randomBytesUnsafe);
      offers.set(pairingLinkId, secret);
      const isIn = yield* relay.addGuest(pairingLinkId, {
        room: linkCodeRoom(fromBase64Url(secret)!),
        role: "host",
        onStream: join(pairingLinkId, secret),
      });
      if (!isIn) {
        yield* withdraw(pairingLinkId);
        return { way: null };
      }
      yield* Effect.sync(() => {
        void runFork(
          Effect.sleep(Math.max(0, DateTime.toEpochMillis(link.expiresAt) - now)).pipe(
            Effect.andThen(withdraw(pairingLinkId)),
          ),
        );
      });
      return { way: { relay: address, secret, page } };
    }),
  });
});

export const layer = Layer.effect(BrowserLinks, make);

/** `FOX_LINK_PAGE_URL` names it until the app has one of its own. */
export const layerPage = Layer.effect(
  PairRelay.BrowserPage,
  Effect.map(HostProcess.Environment, ({ FOX_LINK_PAGE_URL: typed }) => {
    const url = typed === undefined ? null : URL.parse(typed);
    if (url === null) return null;
    const here = ["127.0.0.1", "localhost"].includes(url.hostname);
    return url.protocol === "https:" || (here && url.protocol === "http:") ? url.origin : null;
  }),
);
