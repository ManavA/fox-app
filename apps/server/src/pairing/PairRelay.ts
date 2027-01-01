import * as NodeWS from "@effect/platform-node/NodeWS";
import type { PairingRelay } from "@t3tools/contracts/pairing";
import {
  type ByteStream,
  endRoom,
  type LinkIdentity,
  type LinkPlatform,
  registerLink,
  RelayLine,
  type RelayOptions,
  type RelayState,
} from "@t3tools/shared/foxLink/client";
import { type LinkRoom, linkPairSecrets } from "@t3tools/shared/foxLink/protocol";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";

import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { forkParked } from "../serverActivation.ts";
import { type PairIdentity, signRaw } from "./pairCertificate.ts";
import * as PairClient from "./PairClient.ts";
import * as PairKeys from "./PairKeys.ts";

const SECRET = "pair-relay";
export const PUBLIC_RELAY = "https://relay.foxapp.us";
/** The relay is a stranger, so what it may make this computer hold is small. */
const MAX_MESSAGE_BYTES = 1024 * 1024;
/** The longest true answer is one line. */
const MAX_ANSWER_BYTES = 4 * 1024;
const POST_TIMEOUT = Duration.seconds(15);
/** Between two tries to use a line that the relay refused. */
const REFUSED_PAUSE = Duration.toMillis(Duration.minutes(1));
const END_AGAIN = Duration.minutes(10);
const RENEW_BEFORE = Duration.toMillis(Duration.days(3));
const REGISTRATION_OFF_PAUSE = Duration.toMillis(Duration.hours(1));
const LAST_WORDS = Duration.minutes(1);
/** The relay itself forgets a pair that nobody used for so long. */
const END_KEPT = Duration.toMillis(Duration.days(30));
const MAX_ENDS = 50;
/** After these the relay has nothing left to end. */
const ENDED_STATUS = [400, 409, 410];

const Room = Schema.Struct({ peer: Schema.String, salt: Schema.String });
/** One file for its owner alone, as it holds the invite word. */
const Setup = Schema.Struct({
  on: Schema.Boolean,
  address: Schema.String,
  word: Schema.NullOr(Schema.String),
  /** Rooms of removed computers that the relay has not been told about. */
  ends: Schema.Array(Schema.Struct({ ...Room.fields, address: Schema.String, at: Schema.Int })),
});
type Setup = typeof Setup.Type;
const StoredSetup = Schema.fromJsonString(Setup);
const encodeSetup = Schema.encodeEffect(StoredSetup);
const decodeSetup = Schema.decodeUnknownEffect(StoredSetup);
const untouched: Setup = { on: false, address: PUBLIC_RELAY, word: null, ends: [] };

/** Null unless it is encrypted, or on this computer. */
export const relayAddress = (typed: string): string | null => {
  const url = URL.parse(typed.trim());
  if (url === null || url.username !== "" || url.password !== "") return null;
  if (url.pathname !== "/" || url.search !== "" || url.hash !== "") return null;
  const here = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  return url.protocol === "https:" || (url.protocol === "http:" && here) ? url.origin : null;
};

export interface PairRoom extends Schema.Schema.Type<typeof Room> {
  readonly fingerprint: string;
}
type PairedKey = Pick<PairKeys.PairRow, "fingerprint" | "keyHash">;
interface Line {
  readonly room: PairRoom;
  readonly relay: RelayLine;
}

/** A browser, or a code that waits for one. It is no paired computer, so it has its own handler. */
export interface RelayGuest {
  readonly room: LinkRoom;
  readonly role?: "host";
  readonly onStream: (stream: ByteStream) => Effect.Effect<void>;
}

/** Where the page for browsers in other networks is served from. Null offers this way to nobody. */
export const BrowserPage = Context.Reference<(address: string) => string | null>(
  "t3/pairing/BrowserPage",
  { defaultValue: () => () => null },
);

/** What became of the line for a guest. "word": the relay wants an invite, or another one. */
export type GuestArrival = "in" | "off" | "word" | "limit" | "ended" | "unreachable";
const GUEST_ARRIVES = Duration.seconds(10);

interface RegistrationLease {
  readonly address: string;
  readonly expiresAt: number | undefined;
  readonly probeAt?: number;
  readonly retryAt: number;
  readonly limit?: { readonly until: number | undefined };
  readonly wordNeeded?: true;
}

const activeRegistrationLimit = (lease: RegistrationLease | undefined, now: number) =>
  lease?.limit !== undefined && (lease.limit.until ?? lease.retryAt) > now
    ? lease.limit
    : undefined;

const registrationArrival = (lease: RegistrationLease | undefined, now: number) => {
  if (activeRegistrationLimit(lease, now) !== undefined) return "limit" as const;
  if (lease?.wordNeeded && lease.retryAt > now) return "word" as const;
};

export interface PairRelayHandler {
  /** The key of whoever sent it is not proven yet. */
  readonly onStream: (fingerprint: string, stream: ByteStream) => Effect.Effect<void>;
  readonly onState: (fingerprint: string) => Effect.Effect<void>;
  /** What `view` says about the lines for browsers may be another thing now. */
  readonly onGuestState: Effect.Effect<void>;
}

/**
 * The way to paired computers on other networks, while the person wants it. The relay passes on
 * bytes; nothing that it says decides who a computer is or what it may do.
 */
export class PairRelay extends Context.Service<
  PairRelay,
  {
    readonly view: Effect.Effect<PairingRelay>;
    readonly serve: (handler: PairRelayHandler) => Effect.Effect<void>;
    /** Another address forgets the word, which was meant for the old one. */
    readonly configure: (input: {
      readonly on?: boolean | undefined;
      readonly address?: string | undefined;
      readonly word?: string | undefined;
    }) => Effect.Effect<void, PairKeys.PairStoreError>;
    /** Keeps one line for each of these computers and no other. */
    readonly follow: (computers: ReadonlyArray<PairedKey>) => Effect.Effect<void>;
    readonly line: (fingerprint: string) => Effect.Effect<RelayLine | null>;
    /** The network changed, the computer woke or someone opened the app. */
    readonly retryNow: Effect.Effect<void>;
    /**
     * Keeps a line for a guest while the relay is on, and says within ten seconds whether this
     * computer is in its room. One that is there already stays.
     */
    readonly addGuest: (id: string, guest: RelayGuest) => Effect.Effect<GuestArrival>;
    readonly removeGuest: (id: string) => Effect.Effect<void>;
    readonly roomOf: (computer: PairedKey) => Effect.Effect<PairRoom | null>;
    /** Ends the room for both sides once `last` is over, now or when the relay answers again. */
    readonly leave: (room: PairRoom, last: Effect.Effect<unknown>) => Effect.Effect<void>;
  }
>()("t3/pairing/PairRelay") {}

const make = Effect.gen(function* () {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const keys = yield* PairKeys.PairKeys;
  const http = yield* HttpClient.HttpClient;
  const clock = yield* Clock.Clock;
  const scope = yield* Effect.scope;
  const context = yield* Effect.context<never>();
  const runFork = Effect.runForkWith(context);
  const runPromise = Effect.runPromiseWith(context);
  const lock = yield* Semaphore.make(1);
  const registrationLock = yield* Semaphore.make(1);
  let registration: RegistrationLease | undefined;
  const lines = new Map<string, Line>();
  const guests = new Map<string, RelayGuest>();
  const browserPageFor = yield* BrowserPage;
  const guestLines = new Map<string, RelayLine>();
  /** The relay turned away the last line for a guest. The line goes with its code; this stays. */
  let guestRefused = false;
  /** Done once this computer is in the guest's room. */
  const arrivals = new Map<string, Deferred.Deferred<GuestArrival>>();
  /** Rooms of removed computers whose last words are still on the way. */
  const leaving = new Set<string>();
  let retriedAt = 0;
  let followed: ReadonlyArray<PairedKey> = [];
  let handler: PairRelayHandler = {
    onStream: (_fingerprint, stream) => Effect.sync(() => stream.close()),
    onState: () => Effect.void,
    onGuestState: Effect.void,
  };

  let setup = yield* secrets.get(SECRET).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.succeed(untouched),
        onSome: (saved) => decodeSetup(new TextDecoder().decode(saved)),
      }),
    ),
    // The cause could show the word.
    Effect.tapError(() => Effect.logWarning("The relay settings could not be read.")),
    Effect.orElseSucceed(() => untouched),
  );
  const save = Effect.fnUntraced(
    function* (next: Setup) {
      const text = yield* encodeSetup(next);
      yield* secrets.set(SECRET, new TextEncoder().encode(text));
      setup = next;
    },
    Effect.mapError((cause) => new PairKeys.PairStoreError({ cause })),
  );

  const platform: LinkPlatform = {
    socket: (url, protocols) =>
      new NodeWS.WebSocket(url, protocols, {
        perMessageDeflate: false,
        maxPayload: MAX_MESSAGE_BYTES,
      }) as unknown as ReturnType<LinkPlatform["socket"]>,
    post: (url, { authorization, body }) =>
      runPromise(
        http
          .execute(
            HttpClientRequest.post(url).pipe(
              HttpClientRequest.setHeader("authorization", authorization),
              HttpClientRequest.bodyText(body),
            ),
          )
          .pipe(
            Effect.flatMap(({ status, stream }) =>
              stream.pipe(
                Stream.runFoldEffect(
                  () => Buffer.alloc(0),
                  (read, chunk) =>
                    read.length + chunk.length > MAX_ANSWER_BYTES
                      ? Effect.fail(new PairClient.PairRequestError({ reason: "bad_answer" }))
                      : Effect.succeed(Buffer.concat([read, chunk])),
                ),
                Effect.map((said) => ({ status, text: said.toString("utf8") })),
              ),
            ),
            Effect.scoped,
            // Else the invite word would follow to wherever the relay points.
            Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
            Effect.timeout(POST_TIMEOUT),
          ),
      ),
    now: () => clock.currentTimeMillisUnsafe(),
    after: (milliseconds, run) => {
      const fiber = runFork(Effect.sleep(milliseconds).pipe(Effect.andThen(Effect.sync(run))));
      return () => fiber.interruptUnsafe();
    },
    random: SecureRandom.randomBytesUnsafe,
  };
  const linkIdentity = (identity: PairIdentity): LinkIdentity => ({
    publicKey: identity.publicKey,
    sign: async (data) => signRaw(identity, data),
  });
  const optionsFor = Effect.fnUntraced(function* (room: LinkRoom) {
    const { address, word } = setup;
    return {
      relay: address,
      identity: linkIdentity(yield* keys.identity),
      room,
      platform,
      ...(word === null ? {} : { invite: word }),
    } satisfies RelayOptions;
  });

  const stop = ({ room, relay }: Line) => {
    lines.delete(room.salt);
    relay.stop();
  };
  const start = Effect.fnUntraced(function* (room: PairRoom) {
    let at: RelayState["at"] = "connecting";
    const options = yield* optionsFor({ peer: room.peer, salt: room.salt });
    const atStart = registration?.address === options.relay ? registration : undefined;
    const relay = new RelayLine({
      ...options,
      onStream: (stream) => void runFork(handler.onStream(room.fingerprint, stream)),
      onLease: (expiresAt) => learnLease(options.relay, expiresAt),
      onState: (state) => {
        if (state.at === at || (state.at === "over" && state.why === "stopped")) return;
        at = state.at;
        void runFork(handler.onState(room.fingerprint));
        if (options.invite === undefined && state.at === "over" && state.why === "refused") {
          void runFork(tryRegistration(options.relay, { atStart }).pipe(Effect.forkIn(scope)));
        }
      },
    });
    lines.set(room.salt, { room, relay });
  });
  const stopGuest = (id: string) => {
    guestLines.get(id)?.stop();
    guestLines.delete(id);
  };
  const stopAll = () => {
    [...lines.values()].forEach(stop);
    [...guestLines.keys()].forEach(stopGuest);
  };
  /** Null while it is still on the way. */
  const arrivalOf = (state: RelayState): GuestArrival | null => {
    switch (state.at) {
      case "alone":
      case "ready":
        return "in";
      case "paused":
        return "limit";
      case "over":
        return state.why === "refused" ? "word" : "ended";
      case "connecting":
        return null;
    }
  };
  const startGuest = Effect.fnUntraced(function* (id: string, guest: RelayGuest) {
    const options = yield* optionsFor(guest.room);
    const atStart = registration?.address === options.relay ? registration : undefined;
    const line = new RelayLine({
      ...options,
      vouch: true,
      ...(guest.role === undefined ? {} : { role: guest.role }),
      onStream: (stream) => void runFork(guest.onStream(stream)),
      onLease: (expiresAt) => learnLease(options.relay, expiresAt),
      onState: (state) => {
        if (state.at === "over" && state.why === "stopped") return;
        const arrival = arrivals.get(id);
        if (state.at === "alone" || state.at === "ready") guestRefused = false;
        if (state.at === "over" && state.why === "refused") guestRefused = true;
        const arrived = arrivalOf(state);
        // Without a word, a refusal can still turn into a registration.
        const mayRegister = arrived === "word" && options.invite === undefined;
        if (arrival !== undefined && arrived !== null && !mayRegister) {
          Deferred.doneUnsafe(arrival, Exit.succeed(arrived));
        }
        void runFork(handler.onGuestState);
        if (mayRegister) {
          void runFork(
            tryRegistration(options.relay, { atStart }).pipe(
              Effect.tap((result) =>
                Effect.sync(() => {
                  if (
                    result !== undefined &&
                    arrival !== undefined &&
                    guestLines.get(id) === line
                  ) {
                    Deferred.doneUnsafe(arrival, Exit.succeed(result));
                  }
                }),
              ),
              Effect.forkIn(scope),
            ),
          );
        }
      },
    });
    guestLines.set(id, line);
  });
  yield* Effect.addFinalizer(() => Effect.sync(stopAll));

  const roomOf = Effect.fn("PairRelay.roomOf")(
    function* ({ fingerprint, keyHash }: PairedKey) {
      const secret = yield* keys.pairSecret(fingerprint);
      return Option.match(secret, {
        onNone: () => null,
        onSome: (known): PairRoom => ({
          fingerprint,
          peer: keyHash,
          salt: linkPairSecrets(known).salt,
        }),
      });
    },
    Effect.tapError((cause) => Effect.logWarning("A pair's secret could not be read", { cause })),
    Effect.orElseSucceed(() => null),
  );

  const follow = Effect.fnUntraced(
    function* (computers: ReadonlyArray<PairedKey>) {
      followed = computers;
      const rooms = setup.on ? yield* Effect.forEach(computers, roomOf) : [];
      const wanted = new Map(rooms.flatMap((room) => (room === null ? [] : [[room.salt, room]])));
      for (const line of lines.values()) {
        if (!wanted.has(line.room.salt) && !leaving.has(line.room.salt)) stop(line);
      }
      for (const room of wanted.values()) if (!lines.has(room.salt)) yield* start(room);
      for (const id of guestLines.keys()) if (!setup.on || !guests.has(id)) stopGuest(id);
      if (!setup.on) return;
      for (const [id, guest] of guests) if (!guestLines.has(id)) yield* startGuest(id, guest);
    },
    Effect.catch((cause) => Effect.logWarning("The relay cannot be used", { cause })),
  );

  const reopenRefused = Effect.fnUntraced(function* (address: string, renewed = false) {
    if (!setup.on || setup.address !== address || setup.word !== null) return;
    for (const line of lines.values()) {
      if (line.relay.state.at === "over" && line.relay.state.why === "refused") stop(line);
    }
    for (const [id, { state }] of guestLines) {
      // The room lets a browser in only until the lease ends that it knows of.
      if (renewed || (state.at === "over" && state.why === "refused")) stopGuest(id);
    }
    yield* follow(followed);
  }, lock.withPermits(1));

  const rememberLease = (address: string, expiresAt: number, at: number) => {
    registration = {
      address,
      expiresAt,
      probeAt: at + Duration.toMillis(END_AGAIN),
      retryAt: Math.max(at, expiresAt - RENEW_BEFORE),
    };
  };
  /** The relay says it when a line comes in, also to a computer that has just started. */
  const learnLease = (address: string, expiresAt: number) => {
    if (!setup.on || setup.address !== address || setup.word !== null) return;
    if (registration?.address === address && (registration.expiresAt ?? 0) >= expiresAt) return;
    rememberLease(address, expiresAt, platform.now());
  };
  const tryRegistration = Effect.fnUntraced(
    function* (address: string, refusal?: { readonly atStart: RegistrationLease | undefined }) {
      if (!setup.on || setup.address !== address || setup.word !== null) return;
      if (lines.size + guestLines.size === 0) return;
      const at = yield* Clock.currentTimeMillis;
      const previous = registration?.address === address ? registration : undefined;
      if (refusal !== undefined && previous?.probeAt !== undefined) {
        if (previous !== refusal.atStart && (previous.expiresAt ?? 0) > at) {
          yield* reopenRefused(address);
          return;
        }
        if (previous.probeAt > at) return;
      } else if (previous !== undefined && previous.retryAt > at) {
        return registrationArrival(previous, at);
      }
      const identity = linkIdentity(yield* keys.identity);
      const answer = yield* Effect.tryPromise({
        try: () => registerLink({ relay: address, identity, platform }),
        catch: () => new PairClient.PairRequestError({ reason: "unreachable" }),
      }).pipe(Effect.option);
      if (!setup.on || setup.address !== address || setup.word !== null) return;
      const now = yield* Clock.currentTimeMillis;
      const later = now + Duration.toMillis(END_AGAIN);
      const result = Option.getOrUndefined(answer);
      if (result?.ok) {
        const before = previous?.expiresAt;
        rememberLease(address, result.expiresAt, now);
        yield* reopenRefused(address, before !== undefined && result.expiresAt > before);
        if (previous?.limit !== undefined || previous?.wordNeeded) yield* handler.onGuestState;
        return;
      }
      const until = result?.until;
      const limit =
        result?.status === 429
          ? { until: until !== undefined && until > now ? until : undefined }
          : undefined;
      const wordNeeded = result?.reason === "off" || result?.reason === "refused";
      registration = {
        address,
        expiresAt: registration?.address === address ? registration.expiresAt : undefined,
        retryAt:
          limit !== undefined
            ? (limit.until ?? later)
            : result === undefined || (result.status >= 500 && result.reason !== "off")
              ? later
              : now + REGISTRATION_OFF_PAUSE,
        ...(limit === undefined ? {} : { limit }),
        ...(wordNeeded ? { wordNeeded: true } : {}),
      };
      if (
        limit !== undefined ||
        previous?.limit !== undefined ||
        wordNeeded !== (previous?.wordNeeded ?? false)
      ) {
        yield* handler.onGuestState;
      }
      if (limit !== undefined) return "limit" as const;
      if (wordNeeded) return "word" as const;
    },
    registrationLock.withPermits(1),
    Effect.orElseSucceed(() => undefined),
  );

  const settleLock = yield* Semaphore.make(1);
  /** Tells the relay of rooms that ended, as far as it answers. */
  const settle = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    for (const end of setup.ends) {
      if (!setup.on || end.address !== setup.address || leaving.has(end.salt)) continue;
      const options = yield* optionsFor({ peer: end.peer, salt: end.salt });
      const answer = yield* Effect.tryPromise({
        try: () => endRoom(options),
        // Not the cause, which could show the word.
        catch: () => new PairClient.PairRequestError({ reason: "unreachable" }),
      }).pipe(Effect.option);
      const over =
        now - end.at > END_KEPT ||
        (Option.isSome(answer) && (answer.value.ok || ENDED_STATUS.includes(answer.value.status)));
      if (!over) continue;
      yield* Effect.suspend(() =>
        save({ ...setup, ends: setup.ends.filter(({ salt }) => salt !== end.salt) }),
      ).pipe(lock.withPermits(1));
    }
  }).pipe(
    Effect.catch((cause) => Effect.logWarning("A pair's room could not be ended", { cause })),
    settleLock.withPermits(1),
  );
  const refreshRegistration = Effect.suspend(() => {
    if (registration === undefined) return Effect.void;
    const refused = [...[...lines.values()].map(({ relay }) => relay), ...guestLines.values()].some(
      ({ state }) => state.at === "over" && state.why === "refused",
    );
    return tryRegistration(
      registration.address,
      refused ? { atStart: registration } : undefined,
    ).pipe(Effect.asVoid);
  });
  yield* forkParked(
    settle.pipe(Effect.andThen(refreshRegistration), Effect.repeat(Schedule.spaced(END_AGAIN))),
  );

  const view = Effect.sync((): PairingRelay => {
    const { on, address, word } = setup;
    const states = [
      ...[...lines.values()]
        .filter(({ room }) => !leaving.has(room.salt))
        .map(({ relay }) => relay),
      ...guestLines.values(),
    ].map(({ state }) => state);
    const any = (at: RelayState["at"]) => states.some((state) => state.at === at);
    const over = (why: string) => states.some((state) => state.at === "over" && state.why === why);
    const paused = states.find((state) => state.at === "paused");
    const refused = over("refused") || (states.length === 0 && guestRefused);
    const lease =
      refused && word === null && registration?.address === address ? registration : undefined;
    const now = platform.now();
    const limit = on ? activeRegistrationLimit(lease, now) : undefined;
    const reset = limit?.until ?? paused?.until;
    const until = reset === undefined ? null : DateTime.makeUnsafe(reset);
    const stateNow = (): PairingRelay["state"] => {
      if (!on) return "off";
      if (limit !== undefined) return "paused";
      if (refused) {
        if (word !== null) return "word_refused";
        if (registrationArrival(lease, now) === "word") return "word_needed";
        return states.length === 0 ? "off" : "connecting";
      }
      if (states.length === 0) return "off";
      if (paused !== undefined) return "paused";
      if (any("ready")) return "connected";
      if (any("alone")) return "alone";
      if (any("connecting")) return "connecting";
      return over("replaced") ? "replaced" : "ended";
    };
    const page = browserPageFor(address);
    return {
      on,
      address,
      hasWord: word !== null,
      state: stateNow(),
      until,
      ...(on && page !== null ? { browsers: true as const } : {}),
      ...(page !== null ? { browserPage: true as const } : {}),
    };
  });

  return PairRelay.of({
    view,
    serve: Effect.fn("PairRelay.serve")((next) => Effect.sync(() => void (handler = next))),
    configure: Effect.fn("PairRelay.configure")(function* ({ on, address, word }) {
      const moved = address !== undefined && address !== setup.address;
      yield* save({
        ...setup,
        on: on ?? setup.on,
        address: address ?? setup.address,
        word: word ?? (moved ? null : setup.word),
      });
      stopAll();
      guestRefused = false;
      yield* follow(followed);
      yield* settle.pipe(Effect.forkIn(scope));
    }, lock.withPermits(1)),
    follow: Effect.fn("PairRelay.follow")((computers) =>
      follow(computers).pipe(lock.withPermits(1)),
    ),
    line: Effect.fn("PairRelay.line")((fingerprint) =>
      Effect.sync(() => {
        const known = [...lines.values()].filter(({ room }) => room.fingerprint === fingerprint);
        // After pairing again there are two for a moment.
        return (known.find(({ room }) => !leaving.has(room.salt)) ?? known[0])?.relay ?? null;
      }),
    ),
    retryNow: Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const again = Math.abs(now - retriedAt) >= REFUSED_PAUSE;
      for (const line of lines.values()) {
        const { state } = line.relay;
        if (state.at !== "over") line.relay.retryNow();
        // The word or the service may be fine by now.
        else if (again && state.why !== "ended") {
          retriedAt = now;
          stop(line);
        }
      }
      for (const [id, line] of guestLines) {
        if (line.state.at !== "over") line.retryNow();
        else if (again && line.state.why !== "ended") {
          retriedAt = now;
          stopGuest(id);
        }
      }
      yield* follow(followed);
    }).pipe(lock.withPermits(1), Effect.withSpan("PairRelay.retryNow")),
    addGuest: Effect.fn("PairRelay.addGuest")(function* (id, guest) {
      const now = guestLines.get(id)?.state;
      if (now !== undefined && arrivalOf(now) === "in") return "in";
      const arrival = yield* Deferred.make<GuestArrival>();
      yield* Effect.suspend(() => {
        stopGuest(id);
        guests.set(id, guest);
        arrivals.set(id, arrival);
        return follow(followed);
      }).pipe(lock.withPermits(1));
      if (!setup.on) return "off";
      const arrived = yield* Deferred.await(arrival).pipe(Effect.timeoutOption(GUEST_ARRIVES));
      if (!setup.on) return "off";
      if (Option.isSome(arrived)) return arrived.value;
      const last = guestLines.get(id)?.state;
      const result = last === undefined ? null : arrivalOf(last);
      if (result === "word" && setup.word === null) {
        const lease = registration?.address === setup.address ? registration : undefined;
        return registrationArrival(lease, platform.now()) ?? "unreachable";
      }
      return result ?? "unreachable";
    }),
    removeGuest: Effect.fn("PairRelay.removeGuest")((id) =>
      Effect.sync(() => {
        guests.delete(id);
        arrivals.delete(id);
        stopGuest(id);
      }).pipe(lock.withPermits(1)),
    ),
    roomOf,
    leave: Effect.fn("PairRelay.leave")(function* (room, last) {
      // It was never used, so the relay knows of no room.
      if (setup === untouched) return;
      leaving.add(room.salt);
      const { peer, salt } = room;
      const at = yield* Clock.currentTimeMillis;
      yield* Effect.suspend(() =>
        save({
          ...setup,
          ends: [...setup.ends, { peer, salt, at, address: setup.address }].slice(-MAX_ENDS),
        }),
      ).pipe(
        lock.withPermits(1),
        Effect.catch((cause) => Effect.logWarning("The end of a pair was not saved", { cause })),
      );
      yield* last.pipe(
        Effect.timeoutOption(LAST_WORDS),
        Effect.andThen(
          Effect.sync(() => {
            leaving.delete(salt);
            const line = lines.get(salt);
            if (line !== undefined) stop(line);
          }),
        ),
        Effect.andThen(settle),
        Effect.forkIn(scope),
      );
    }),
  });
});

export const layer = Layer.effect(PairRelay, make);
