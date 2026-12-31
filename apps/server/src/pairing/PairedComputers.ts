import * as NodeNet from "node:net";

import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { managedCapabilityDenial } from "@t3tools/contracts/managedPolicy";
import {
  PairAccess,
  pairAccessRank,
  PairComputer,
  PAIRING_PROTOCOL,
  type NearbyComputer,
  type PairedComputer,
  PairingError,
  type PairingFailureReason,
  type PairingJoinInput,
  type PairingRelayInput,
  type PairingSnapshot,
  type PairingStep,
} from "@t3tools/contracts/pairing";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import { isPrivateNetworkAddress } from "../startupAccess.ts";
import * as MemorySync from "./MemorySync.ts";
import { MacLocalNetwork } from "./macLocalNetwork.ts";
import * as PairClient from "./PairClient.ts";
import * as PairDoor from "./PairDoor.ts";
import * as PairFinder from "./PairFinder.ts";
import * as PairKeys from "./PairKeys.ts";
import * as PairRelay from "./PairRelay.ts";
import * as PairedWorkers from "./PairedWorkers.ts";
import { PairRoutes, pairOrigin } from "./PairRoutes.ts";
import { cleanComputer } from "./pairName.ts";
import {
  attemptOf,
  codeKey,
  digitsOf,
  makeCode,
  makeNonce,
  type PairTranscript,
  proofOf,
  sameProof,
} from "./pairProof.ts";

/** Wrong codes from one key. A new key costs nothing, so there is a limit for all as well. */
const CODE_TRIES = 5;
const CODE_TRIES_IN_ALL = 20;
/** One 401 leads to one new sign-in, not to one per request. */
const REFUSED_PAUSE = Duration.seconds(5);
/** A look this late means that the computer slept. */
const SLEPT = Duration.seconds(10);
const ASK_TIMEOUT = Duration.seconds(40);
/** How long a declined computer may still come to hear it. */
const DECLINED_GRACE = Duration.seconds(10);
const MAX_ADDRESSES = 8;
const HEAD_START = Duration.millis(250);
/** For all addresses together, when there is another way after them. */
const DIRECT_WITHIN = Duration.seconds(4);
/** Between two greetings over the relay, where each costs. Its line shows in between who is there. */
const FAR_CONTACT = Duration.toMillis(Duration.minutes(15));
/** The answer to "remove" may come over the room that ends with it. */
const REMOVED_GRACE = Duration.seconds(2);

export interface PairTimings {
  /** How long a code lives, and then how long both people have to agree. */
  readonly code: Duration.Duration;
  readonly poll: Duration.Duration;
  readonly contact: Duration.Duration;
  /** How often to look whether the network changed or the computer slept. */
  readonly watch: Duration.Duration;
}
export class PairTiming extends Context.Reference<PairTimings>("t3/pairing/PairTiming", {
  defaultValue: () => ({
    code: Duration.minutes(5),
    poll: Duration.seconds(1),
    contact: Duration.minutes(1),
    watch: Duration.seconds(5),
  }),
}) {}

/** How long a computer that just went away is looked for at each `watch`: it may be restarting. */
const RETURNS_WITHIN = Duration.minutes(1);

/** What a paired computer says of itself at each contact. */
const Greeting = Schema.Struct({
  pairing: Schema.Int,
  computer: PairComputer,
  addresses: Schema.Array(Schema.String.check(Schema.isMaxLength(64))).check(
    Schema.isMaxLength(MAX_ADDRESSES),
  ),
  /** What the hearer may do at the speaker. */
  access: PairAccess,
  /** The hearer's live session at the speaker. */
  session: Schema.NullOr(Schema.String),
});
const Invitation = Schema.Struct({
  pairing: Schema.Int,
  computer: PairComputer,
  salt: Schema.String,
  nonce: Schema.String,
});
const JoinRequest = Schema.Struct({
  computer: PairComputer,
  nonce: Schema.String.check(Schema.isMaxLength(64)),
  proof: Schema.String.check(Schema.isMaxLength(64)),
});
const JoinAnswer = Schema.Struct({ proof: Schema.String });
const Refusal = Schema.Struct({
  error: Schema.String,
  triesLeft: Schema.optionalKey(Schema.Int),
});
const ConfirmRequest = Schema.Struct({ access: PairAccess });
const ResultRequest = Schema.Struct({ attempt: Schema.String.check(Schema.isMaxLength(64)) });
const PairResult = Schema.Union([
  Schema.Struct({ state: Schema.Literal("waiting") }),
  Schema.Struct({ state: Schema.Literal("paired"), access: PairAccess }),
]);

const decodeGreeting = Schema.decodeUnknownOption(Greeting);
const decodeInvitation = Schema.decodeUnknownOption(Invitation);
const decodeJoinRequest = Schema.decodeUnknownOption(JoinRequest);
const decodeJoinAnswer = Schema.decodeUnknownOption(JoinAnswer);
const decodeRefusal = Schema.decodeUnknownOption(Refusal);
const decodeConfirmRequest = Schema.decodeUnknownOption(ConfirmRequest);
const decodeResultRequest = Schema.decodeUnknownOption(ResultRequest);
const decodePairResult = Schema.decodeUnknownOption(PairResult);

interface Showing {
  readonly kind: "code";
  readonly code: string;
  readonly key: Buffer;
  readonly salt: string;
  readonly nonce: string;
  readonly addresses: ReadonlyArray<string>;
  readonly expiresAt: DateTime.Utc;
  readonly wrong: Map<string, number>;
}
interface Agreeing {
  readonly kind: "agree";
  readonly showedCode: boolean;
  readonly other: PairComputer;
  readonly fingerprint: string;
  readonly keyHash: string;
  readonly secret: Uint8Array;
  readonly digits: string;
  readonly replaces: boolean;
  readonly linked: boolean;
  readonly expiresAt: DateTime.Utc;
  /** Where the computer with the code answers; empty on that computer itself. */
  readonly at: ReadonlyArray<string>;
  asked: PairAccess | null;
  confirmed: boolean;
}
type Session =
  | { readonly kind: "none"; readonly step: PairingStep }
  | { readonly kind: "starting" }
  | Showing
  | Agreeing;

const idle: Session = { kind: "none", step: { step: "idle" } };
const ok = (body: unknown): PairDoor.PairDoorAnswer => ({ status: 200, body });
const refuse = (error: string, more: object = {}): PairDoor.PairDoorAnswer => ({
  status: 403,
  body: { error, ...more },
});
const malformed: PairDoor.PairDoorAnswer = { status: 400, body: { error: "bad_request" } };

const parseAddress = (typed: string) => {
  const [address = "", port = String(PairDoor.PAIR_PORTS[0]), ...rest] = typed.trim().split(":");
  const number = Number(port);
  return rest.length === 0 &&
    NodeNet.isIPv4(address) &&
    isPrivateNetworkAddress(address) &&
    Number.isInteger(number) &&
    number > 0 &&
    number < 65_536
    ? { address, port: number }
    : undefined;
};

const failed = (
  reason: PairingFailureReason,
  more: { readonly triesLeft?: number; readonly older?: string } = {},
) => new PairingError({ reason, ...more });

const stored = <A>(effect: Effect.Effect<A, PairKeys.PairStoreError>) =>
  effect.pipe(Effect.mapError((cause) => new PairingError({ reason: "storage", cause })));

const replacesKnown = (
  known: ReadonlyArray<PairKeys.PairRow>,
  computer: PairComputer,
  fingerprint: string,
) =>
  known.some(
    (row) => (row.environmentId === computer.environmentId) !== (row.fingerprint === fingerprint),
  );

/**
 * The person's other computers. Each side keeps the other's key once both people agreed, and from
 * then on trusts that key alone, at whatever address it answers.
 */
export class PairedComputers extends Context.Service<
  PairedComputers,
  {
    readonly changes: Stream.Stream<PairingSnapshot>;
    /** `changes`, after asking every computer again whether it is on. */
    readonly subscribe: Stream.Stream<PairingSnapshot>;
    readonly refresh: Effect.Effect<void>;
    /** Someone opened the app: tries at once those that did not answer last time. */
    readonly wake: Effect.Effect<void>;
    /** Computers that show a code. It looks only while someone listens. */
    readonly nearby: Stream.Stream<ReadonlyArray<NearbyComputer>, PairingError>;
    readonly showCode: Effect.Effect<void, PairingError>;
    readonly join: (input: PairingJoinInput) => Effect.Effect<void, PairingError>;
    /** This person agrees. The computer with the code decides last and can only allow less. */
    readonly confirm: (access: PairAccess) => Effect.Effect<void, PairingError>;
    readonly cancel: Effect.Effect<void>;
    readonly setAccess: (
      environmentId: EnvironmentId,
      access: PairAccess,
    ) => Effect.Effect<void, PairingError>;
    readonly setSendsWork: (
      environmentId: EnvironmentId,
      sendsWork: boolean,
    ) => Effect.Effect<void, PairingError>;
    readonly setAnswersWork: (
      environmentId: EnvironmentId,
      answersWork: boolean,
    ) => Effect.Effect<void, PairingError>;
    readonly remove: (
      environmentId: EnvironmentId,
    ) => Effect.Effect<{ readonly toldThere: boolean }, PairingError>;
    readonly setRelay: (input: PairingRelayInput) => Effect.Effect<void, PairingError>;
  }
>()("t3/pairing/PairedComputers") {}

const make = Effect.gen(function* () {
  const keys = yield* PairKeys.PairKeys;
  const door = yield* PairDoor.PairDoor;
  const finder = yield* PairFinder.PairFinder;
  const workers = yield* PairedWorkers.PairedWorkers;
  const memory = yield* MemorySync.MemorySync;
  const routes = yield* PairRoutes;
  const relay = yield* PairRelay.PairRelay;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const { managedPolicy } = yield* ServerSettings.ServerSettingsService;
  const timing = yield* PairTiming;
  const blockedByMac = yield* MacLocalNetwork;
  const scope = yield* Effect.scope;
  const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());
  const doorLock = yield* Semaphore.make(1);
  const disabled =
    managedCapabilityDenial(managedPolicy, "linkedEnvironments") !== undefined ||
    managedCapabilityDenial(managedPolicy, "remoteClients") !== undefined;

  let session: Session = idle;
  let declined: string | null = null;
  const refusedAt = new Map<EnvironmentId, DateTime.Utc>();
  const status = new Map<EnvironmentId, PairedComputer["status"]>();
  /** Keys of the computers that only the relay reaches, and when they were last greeted over it. */
  const far = new Map<string, number>();
  let lookOutUntil = 0;
  let alone = false;
  /** When each computer last greeted this one directly. It does so once per `contact`. */
  const reachedUs = new Map<EnvironmentId, number>();
  const reachedLately = (computer: EnvironmentId, now: number) =>
    Math.abs(now - (reachedUs.get(computer) ?? 0)) < Duration.toMillis(timing.contact) * 1.5;
  /** The computers that did not answer this one last time, and since when. */
  const unreached = new Map<
    EnvironmentId,
    { readonly since: number; readonly oneWay: boolean; readonly blocked: boolean }
  >();
  const forgetStatus = (computer: EnvironmentId) => {
    status.delete(computer);
    reachedUs.delete(computer);
    unreached.delete(computer);
  };
  const snapshot = yield* SubscriptionRef.make<PairingSnapshot>({
    step: { step: "idle" },
    computers: [],
  });

  const rows = keys.list.pipe(
    Effect.tapError((cause) => Effect.logWarning("Paired computers could not be read", { cause })),
    Effect.orElseSucceed((): ReadonlyArray<PairKeys.PairRow> => []),
  );

  const own = Effect.map(
    environment.getDescriptor,
    ({ environmentId, label, platform, serverVersion }): PairComputer => ({
      environmentId,
      label: Array.from(label).slice(0, 100).join("").trim() || "Fox",
      os: platform.os,
      version: serverVersion.slice(0, 100),
    }),
  );

  const stepOf = (current: Session): PairingStep => {
    switch (current.kind) {
      case "none":
        return current.step;
      case "starting":
        return { step: "idle" };
      case "code": {
        const { code, addresses, expiresAt } = current;
        return { step: "code", code, addresses, expiresAt };
      }
      case "agree": {
        const { other, digits, showedCode, asked, confirmed, replaces, linked, expiresAt } =
          current;
        return {
          step: "confirm",
          other,
          digits,
          showedCode,
          asked,
          confirmed,
          replaces,
          linked,
          expiresAt,
        };
      }
    }
  };

  const publish = Effect.gen(function* () {
    const computers = (yield* rows).map(
      ({
        fingerprint: _fingerprint,
        keyHash: _keyHash,
        sessionId: _sessionId,
        theirSession: _theirSession,
        addresses: _addresses,
        ...row
      }): PairedComputer => {
        const now = status.get(row.environmentId) ?? "off";
        const failure = unreached.get(row.environmentId);
        return {
          ...row,
          status: now,
          ...(now === "on" && failure?.oneWay === true ? { oneWay: true } : {}),
          ...(failure?.blocked === true ? { localNetworkBlocked: true } : {}),
        };
      },
    );
    const step = stepOf(session);
    yield* SubscriptionRef.set(snapshot, { step, computers, relay: yield* relay.view });
  });

  const waysTo = (addresses: ReadonlyArray<string>) =>
    addresses.flatMap((entry) => {
      const at = parseAddress(entry);
      return at === undefined ? [] : [PairClient.tcp(at.address, at.port)];
    });

  type Known = Pick<PairKeys.PairRow, "addresses" | "fingerprint">;
  /** `near` tries the addresses first even if they did not answer last time, `only_near` no relay. */
  type Reach = "any" | "near" | "only_near";

  /**
   * A connection to the computer with that key: at its addresses, else over the relay. Where only
   * the relay worked last time it goes first, or each request would wait for silent addresses.
   */
  const connectTo = Effect.fn("PairedComputers.connectTo")(function* (
    { addresses, fingerprint }: Known,
    reach: Reach = "any",
  ) {
    const identity = yield* keys.identity;
    const input = { identity, expected: fingerprint };
    const line = reach === "only_near" ? null : yield* relay.line(fingerprint);
    const ways = waysTo(addresses);
    const near =
      ways.length === 0
        ? Effect.fail(new PairClient.PairRequestError({ reason: "unreachable" }))
        : // One that stays silent must not hold up the next.
          Effect.raceAll(
            ways.map((via, index) =>
              PairClient.connect({ ...input, via }).pipe(
                Effect.delay(Duration.times(HEAD_START, index)),
              ),
            ),
          ).pipe(Effect.tap(() => Effect.sync(() => far.delete(fingerprint))));
    if (line === null) return yield* near;
    const relayed = PairClient.connectOver(line, input).pipe(
      Effect.tap(() => Effect.sync(() => far.set(fingerprint, far.get(fingerprint) ?? 0))),
    );
    return far.has(fingerprint) && reach === "any"
      ? yield* relayed.pipe(Effect.catch(() => near))
      : yield* near.pipe(
          Effect.timeout(DIRECT_WITHIN),
          Effect.catch(() => relayed),
        );
  });

  /** Asks one computer, and trusts only its saved key. */
  const ask = Effect.fn("PairedComputers.ask")(function* (
    computer: Known,
    path: string,
    body: unknown,
    { limits, reach }: { readonly limits?: PairClient.PairLimits; readonly reach?: Reach } = {},
  ) {
    const answer = yield* connectTo(computer, reach).pipe(
      Effect.flatMap((connection) =>
        PairClient.send(connection, {
          path: `${PairDoor.PAIR_PATH}${path}`,
          body,
          ...(limits === undefined ? {} : { limits }),
        }),
      ),
      // Many silent addresses must not add up.
      Effect.timeout(limits?.time ?? ASK_TIMEOUT),
      Effect.option,
    );
    return Option.getOrNull(answer);
  });

  const ownAddresses = Effect.gen(function* () {
    const port = yield* door.port;
    if (port === null) return [];
    return (yield* door.addresses).slice(0, MAX_ADDRESSES).map((address) => `${address}:${port}`);
  });

  const greetingFor = Effect.fnUntraced(function* (row: PairKeys.PairRow) {
    return {
      pairing: PAIRING_PROTOCOL,
      computer: yield* own,
      addresses: yield* ownAddresses,
      access: row.access,
      session: yield* workers.sessionOf(row),
    };
  });

  const recordGreeting = Effect.fnUntraced(function* (
    row: PairKeys.PairRow,
    { computer, addresses, access, session: theirs }: typeof Greeting.Type,
  ) {
    const usable = addresses.filter((address) => parseAddress(address) !== undefined);
    if (usable.length > 0) yield* keys.setAddresses(row.environmentId, usable);
    const at = yield* DateTime.now;
    // Its key names it; the id it claims now must not move the row.
    yield* keys.seen({ ...cleanComputer(computer), environmentId: row.environmentId }, access, at);
    status.set(row.environmentId, "on");
    const now = { ...row, addresses: usable.length > 0 ? usable : row.addresses };
    // Not awaited: it asks that computer, which may be waiting for this answer.
    yield* workers
      .follow(row.environmentId, {
        session: theirs,
        signIn: Effect.map(ask(now, "link", {}), (answer) => answer?.body),
      })
      .pipe(Effect.forkIn(scope));
    yield* memory.met(row.environmentId).pipe(Effect.forkIn(scope));
  });

  const contact = Effect.fn("PairedComputers.contact")(
    function* (row: PairKeys.PairRow, routine = false) {
      const { fingerprint } = row;
      const now = yield* Clock.currentTimeMillis;
      const greetedAt = far.get(fingerprint);
      // While its line lasts, the relay shows that it is still there.
      const spared =
        routine &&
        status.get(row.environmentId) === "on" &&
        greetedAt !== undefined &&
        Math.abs(now - greetedAt) < FAR_CONTACT &&
        (yield* relay.line(fingerprint))?.state.at === "ready";
      const answer = yield* ask(row, "hello", yield* greetingFor(row), {
        reach: spared ? "only_near" : "near",
      });
      if (answer === null && spared) return;
      if (answer !== null && far.has(fingerprint)) far.set(fingerprint, now);
      if (answer === null) {
        const blocked = yield* blockedByMac(row.addresses);
        const failedAt = yield* Clock.currentTimeMillis;
        const since = unreached.get(row.environmentId)?.since ?? failedAt;
        // One that came by before the first failure may just have been switched off.
        const oneWay = (reachedUs.get(row.environmentId) ?? 0) > since;
        unreached.set(row.environmentId, { since, oneWay, blocked });
        if (reachedLately(row.environmentId, failedAt)) return;
      } else {
        unreached.delete(row.environmentId);
      }
      const greeting = decodeGreeting(answer?.body);
      const refusal = Option.getOrUndefined(decodeRefusal(answer?.body));
      if (answer?.status === 200 && Option.isSome(greeting)) {
        if (greeting.value.pairing === PAIRING_PROTOCOL) {
          return yield* recordGreeting(row, greeting.value);
        }
        status.set(row.environmentId, "other_version");
      } else if (refusal?.error === "needs_update") {
        status.set(row.environmentId, "other_version");
      } else {
        if (status.get(row.environmentId) === "on") {
          lookOutUntil = now + Duration.toMillis(RETURNS_WITHIN);
        }
        status.set(row.environmentId, answer?.status === 403 ? "removed" : "off");
      }
    },
    Effect.catch((cause) => Effect.logWarning("A paired computer could not be saved", { cause })),
  );
  const greetAll = Effect.fnUntraced(function* (routine: boolean) {
    const greet = (row: PairKeys.PairRow) => contact(row, routine);
    yield* Effect.forEach(yield* rows, greet, { concurrency: 4, discard: true });
    yield* publish;
  });
  const refresh = greetAll(false);

  /** A computer came to the relay or left it. */
  const lineChanged = Effect.fn("PairedComputers.lineChanged")(function* (fingerprint: string) {
    const row = (yield* rows).find((known) => known.fingerprint === fingerprint);
    if (row !== undefined) {
      const ready = (yield* relay.line(fingerprint))?.state.at === "ready";
      if (ready && status.get(row.environmentId) !== "on") yield* contact(row);
      if (!ready && far.delete(fingerprint)) {
        const now = yield* Clock.currentTimeMillis;
        if (!reachedLately(row.environmentId, now)) status.set(row.environmentId, "off");
      }
    }
    yield* publish;
  });

  const greetSilent = Effect.gen(function* () {
    const silent = (yield* rows).filter(
      ({ environmentId }) => status.get(environmentId) !== "on" || unreached.has(environmentId),
    );
    if (silent.length === 0) return;
    yield* Effect.forEach(silent, (row) => contact(row), { concurrency: 4, discard: true });
    yield* publish;
  });

  /** Contacts at intervals, and at once when the network came back or the computer woke. */
  const keepContact = Effect.gen(function* () {
    let network = "";
    let lookedAt = 0;
    let contactAt = 0;
    yield* Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      // With no paired computer and no line for a browser, nobody waits for the network.
      const unused = alone && (yield* relay.view).state === "off";
      if (unused && now >= lookedAt && now < contactAt) return;
      const before = network;
      network = (yield* door.addresses).join();
      const late =
        Math.abs(now - lookedAt) > Duration.toMillis(timing.watch) + Duration.toMillis(SLEPT);
      const woke = late || network !== before;
      if (woke) {
        lookOutUntil = now + Duration.toMillis(RETURNS_WITHIN);
        yield* relay.retryNow;
      }
      if (now >= contactAt || woke) {
        alone = (yield* rows).length === 0;
        if (!alone) yield* greetAll(!woke);
        contactAt = (yield* Clock.currentTimeMillis) + Duration.toMillis(timing.contact);
      } else if (
        now < lookOutUntil ||
        [...unreached.keys()].some(
          (computer) => status.get(computer) === "on" && !reachedLately(computer, now),
        )
      ) {
        yield* greetSilent;
      }
      lookedAt = yield* Clock.currentTimeMillis;
    }).pipe(Effect.repeat(Schedule.spaced(timing.watch)));
  });
  const wake = Effect.andThen(relay.retryNow, greetSilent);

  /** The timer that ends a session does not run while the computer sleeps. */
  const overdue = ({ expiresAt }: Showing | Agreeing) =>
    Effect.map(DateTime.now, (now) => DateTime.isLessThanOrEqualTo(expiresAt, now));
  const deadline = Effect.map(DateTime.now, (now) => DateTime.addDuration(now, timing.code));

  /** Open while a code is shown, both people decide, or a pair exists. Shut otherwise. */
  const syncDoor: Effect.Effect<number | null> = Effect.suspend(() =>
    Effect.gen(function* () {
      const wanted =
        !disabled &&
        (session.kind === "code" ||
          (session.kind === "agree" && session.showedCode) ||
          declined !== null ||
          (yield* rows).length > 0);
      if (!wanted) {
        yield* relay.follow([]);
        yield* door.close;
        return null;
      }
      const identity = yield* keys.identity.pipe(
        Effect.tapError((cause) => Effect.logWarning("The pairing key is unusable", { cause })),
        Effect.option,
      );
      if (Option.isNone(identity)) return null;
      const port = yield* door.open(identity.value, handle);
      yield* relay.follow(port === null ? [] : yield* rows);
      return port;
    }),
  ).pipe(doorLock.withPermits(1));

  const end = Effect.fnUntraced(function* (step: PairingStep) {
    session = { kind: "none", step };
    yield* syncDoor;
    yield* publish;
  });
  const begin = Effect.fnUntraced(function* (next: Showing | Agreeing) {
    session = next;
    yield* publish;
    yield* Effect.sleep(timing.code).pipe(
      Effect.andThen(
        Effect.suspend(() =>
          session === next ? end({ step: "failed", reason: "code_ended" }) : Effect.void,
        ),
      ),
      Effect.forkIn(scope),
    );
  });

  /** `last` is what the two still have to say to each other. */
  const forget = Effect.fnUntraced(function* (row: PairKeys.PairRow, last: Effect.Effect<unknown>) {
    const room = yield* relay.roomOf(row);
    yield* workers.ending(
      ({ environmentId }) => environmentId === row.environmentId,
      keys.remove(row.environmentId),
    );
    if (room !== null) yield* relay.leave(room, last);
    yield* routes.drop(row.fingerprint);
    yield* workers.leave(row.environmentId).pipe(Effect.forkIn(scope));
    forgetStatus(row.environmentId);
    yield* memory.refresh.pipe(Effect.forkIn(scope));
    yield* syncDoor;
    yield* publish;
  });

  const answerJoin = Effect.fnUntraced(function* ({
    body,
    fingerprint,
    keyHash,
    secret,
  }: PairDoor.PairDoorRequest) {
    const join = decodeJoinRequest(body);
    if (Option.isNone(join)) return malformed;
    const { proof, nonce: joinerNonce } = join.value;
    const computer = cleanComputer(join.value.computer);
    if (computer.environmentId === (yield* own).environmentId) return refuse("self");
    if (session.kind === "code" && (yield* overdue(session))) {
      yield* end({ step: "failed", reason: "code_ended" });
      return refuse("code_ended");
    }
    const linked = yield* workers.linkedElsewhere(computer.environmentId);
    const { fingerprint: host } = yield* keys.identity;
    const known = yield* keys.list;
    const expiresAt = yield* deadline;
    // One step from the check to the new session, so two joins cannot both spend the code.
    const outcome = yield* Effect.sync(() => {
      if (session.kind !== "code") return { answer: refuse("code_ended") };
      if ((session.wrong.get(fingerprint) ?? 0) >= CODE_TRIES) {
        return { answer: refuse("code_ended") };
      }
      const { key, nonce: hostNonce } = session;
      const transcript: PairTranscript = { host, joiner: fingerprint, hostNonce, joinerNonce };
      if (!sameProof(proof, proofOf(key, "join", transcript))) {
        const wrong = (session.wrong.get(fingerprint) ?? 0) + 1;
        session.wrong.set(fingerprint, wrong);
        const all = [...session.wrong.values()].reduce((sum, count) => sum + count, 0);
        if (all >= CODE_TRIES_IN_ALL) {
          session = { kind: "starting" };
          return { answer: refuse("code_ended"), ended: true };
        }
        const triesLeft = CODE_TRIES - wrong;
        return {
          answer: triesLeft > 0 ? refuse("wrong_code", { triesLeft }) : refuse("code_ended"),
        };
      }
      const agreed: Agreeing = {
        kind: "agree",
        showedCode: true,
        other: computer,
        fingerprint,
        keyHash,
        secret,
        digits: digitsOf(key, transcript),
        replaces: replacesKnown(known, computer, fingerprint),
        linked,
        expiresAt,
        at: [],
        asked: null,
        confirmed: false,
      };
      session = agreed;
      return { answer: ok({ proof: proofOf(key, "host", transcript) }), agreed };
    });
    if (outcome.agreed !== undefined) yield* begin(outcome.agreed);
    if (outcome.ended === true) yield* end({ step: "failed", reason: "code_ended" });
    return outcome.answer;
  });

  /** The joining computer's agreement under way, when `fingerprint` is the one that joined. */
  const agreeingWith = Effect.fnUntraced(function* (fingerprint: string) {
    const agreed = session;
    if (agreed.kind !== "agree" || !agreed.showedCode || agreed.fingerprint !== fingerprint) return;
    if (!agreed.confirmed && (yield* overdue(agreed))) {
      if (session === agreed) yield* end({ step: "failed", reason: "code_ended" });
      return;
    }
    return agreed;
  });

  const answerPaired: PairDoor.PairDoorHandler["answer"] = Effect.fn("PairedComputers.answer")(
    function* (request) {
      const { path, body, fingerprint } = request;
      const row = (yield* keys.list).find((known) => known.fingerprint === fingerprint);
      switch (path.slice(PairDoor.PAIR_PATH.length)) {
        case "hello": {
          const greeting = decodeGreeting(body);
          if (row !== undefined && Option.isSome(greeting)) {
            if (greeting.value.pairing !== PAIRING_PROTOCOL) return refuse("needs_update");
            if (!request.relayed) {
              reachedUs.set(row.environmentId, yield* Clock.currentTimeMillis);
            }
            yield* recordGreeting(row, greeting.value);
            yield* publish;
            // It is there now, so this shows whether only its direction works.
            if (unreached.has(row.environmentId)) {
              yield* contact(row).pipe(Effect.andThen(publish), Effect.forkIn(scope));
            }
            return ok(yield* greetingFor(row));
          }
          const computer = yield* own;
          if (session.kind !== "code" || request.relayed) return refuse("not_paired");
          const { salt, nonce } = session;
          return ok({ pairing: PAIRING_PROTOCOL, computer, salt, nonce });
        }
        case "join":
          return yield* answerJoin(request);
        case "confirm": {
          const wanted = decodeConfirmRequest(body);
          if (Option.isNone(wanted)) return malformed;
          const agreed = yield* agreeingWith(fingerprint);
          if (agreed === undefined || agreed.asked !== null) return refuse("not_paired");
          agreed.asked = wanted.value.access;
          yield* publish;
          return ok({});
        }
        case "result": {
          const attempt = Option.match(decodeResultRequest(body), {
            onNone: () => "",
            onSome: (wanted) => wanted.attempt,
          });
          if ((yield* agreeingWith(fingerprint)) !== undefined) return ok({ state: "waiting" });
          if (declined === fingerprint) {
            declined = null;
            yield* syncDoor;
            return refuse("declined");
          }
          // An earlier pairing with the same computer is no answer to this one.
          const secret = yield* keys.pairSecret(fingerprint);
          return row !== undefined &&
            Option.isSome(secret) &&
            sameProof(attempt, attemptOf(secret.value))
            ? ok({ state: "paired", access: row.access })
            : refuse("not_paired");
        }
        case "cancel": {
          const agreed = yield* agreeingWith(fingerprint);
          if (agreed === undefined || agreed.confirmed) return refuse("not_paired");
          yield* end({ step: "failed", reason: "declined" });
          return ok({});
        }
        case "link": {
          const session = row === undefined ? null : yield* workers.admit(fingerprint);
          return session === null ? refuse("not_allowed") : ok(session);
        }
        case PairDoor.MEMORY_ROUTE:
          return row === undefined
            ? refuse("not_paired")
            : yield* memory.answer(row.environmentId, body);
        case "remove": {
          if (row === undefined) return refuse("not_paired");
          yield* forget(row, Effect.sleep(REMOVED_GRACE));
          return { ...ok({}), ends: true as const };
        }
        default:
          return refuse("not_paired");
      }
    },
    Effect.catch((cause) =>
      Effect.logWarning("A paired computer's request failed", { cause }).pipe(
        Effect.as({ status: 500, body: { error: "failed" } }),
      ),
    ),
  );

  const handle: PairDoor.PairDoorHandler = {
    answer: answerPaired,
    letsWork: (fingerprint) =>
      Effect.map(rows, (known) =>
        known.some((row) => row.fingerprint === fingerprint && PairKeys.allowsWorkers(row.access)),
      ),
    knows: (fingerprint) =>
      Effect.map(rows, (known) => known.some((row) => row.fingerprint === fingerprint)),
  };
  yield* relay.serve({
    onStream: (fingerprint, stream) => door.accept(stream, fingerprint),
    onState: lineChanged,
    onGuestState: publish,
  });
  yield* memory.serve((row, body) =>
    ask(row, PairDoor.MEMORY_ROUTE, body, { limits: PairDoor.MEMORY_LIMITS }),
  );
  yield* routes.serve(
    (origin) =>
      runPromise(
        Effect.gen(function* () {
          const row = (yield* keys.list).find((known) => pairOrigin(known.fingerprint) === origin);
          if (row === undefined) return yield* failed("unknown_computer");
          const { socket } = yield* connectTo(row);
          // Work got through, so the list must not go on calling it off.
          if (status.get(row.environmentId) === "off" || unreached.has(row.environmentId)) {
            yield* contact(row).pipe(Effect.andThen(publish), Effect.forkIn(scope));
          }
          return socket;
        }),
      ),
    (origin) =>
      Effect.gen(function* () {
        const row = (yield* rows).find((known) => pairOrigin(known.fingerprint) === origin);
        if (row === undefined) return;
        const now = yield* DateTime.now;
        const last = refusedAt.get(row.environmentId);
        const pause = last === undefined ? undefined : DateTime.distance(last, now);
        if (
          pause !== undefined &&
          Duration.isGreaterThanOrEqualTo(pause, Duration.zero) &&
          Duration.isLessThan(pause, REFUSED_PAUSE)
        ) {
          return;
        }
        refusedAt.set(row.environmentId, now);
        yield* keys.setTheirSession(row.environmentId, null);
        yield* contact(row).pipe(Effect.andThen(publish));
      }).pipe(Effect.ignoreCause({ log: true }), Effect.forkIn(scope), Effect.asVoid),
  );

  const requireFree = Effect.suspend(() => {
    if (disabled) return Effect.fail(failed("disabled"));
    if (session.kind !== "none") return Effect.fail(failed("busy"));
    session = { kind: "starting" };
    return Effect.void;
  });
  const releaseStart = Effect.sync(() => {
    if (session.kind === "starting") session = idle;
  });

  const showCode = Effect.gen(function* () {
    yield* requireFree;
    yield* Effect.gen(function* () {
      const [code, salt, nonce] = [makeCode(), makeNonce(), makeNonce()];
      const next: Showing = {
        kind: "code",
        code,
        key: yield* codeKey(code, salt),
        salt,
        nonce,
        addresses: [],
        wrong: new Map(),
        expiresAt: yield* deadline,
      };
      session = next;
      yield* syncDoor;
      const addresses = yield* ownAddresses;
      if (addresses.length === 0) {
        yield* end({ step: "idle" });
        return yield* failed("network");
      }
      const shown = { ...next, addresses };
      yield* begin(shown);
      const port = yield* door.port;
      if (port === null) return;
      yield* finder.announce(yield* own, port).pipe(
        Effect.raceFirst(
          SubscriptionRef.changes(snapshot).pipe(
            Stream.takeUntil(() => session !== shown),
            Stream.runDrain,
          ),
        ),
        Effect.forkIn(scope),
      );
    }).pipe(Effect.ensuring(releaseStart));
  }).pipe(Effect.withSpan("PairedComputers.showCode"));

  const joinAt = Effect.fnUntraced(function* (
    code: string,
    at: { readonly address: string; readonly port: number },
  ) {
    const identity = yield* stored(keys.identity);
    const send = (path: string, body: unknown, expected?: string) =>
      PairClient.request({
        identity,
        via: PairClient.tcp(at.address, at.port),
        path: `${PairDoor.PAIR_PATH}${path}`,
        body,
        ...(expected === undefined ? {} : { expected }),
      }).pipe(Effect.mapError(() => failed("unreachable")));
    const hello = yield* send("hello", {}).pipe(
      Effect.catch((cause) =>
        Effect.flatMap(blockedByMac([`${at.address}:${at.port}`]), (blocked) =>
          Effect.fail(blocked ? failed("local_network") : cause),
        ),
      ),
    );
    if (hello.fingerprint === identity.fingerprint) return yield* failed("self");
    const invitation = decodeInvitation(hello.body);
    if (hello.status !== 200 || Option.isNone(invitation)) return yield* failed("no_code");
    const { pairing, salt, nonce: hostNonce } = invitation.value;
    const other = cleanComputer(invitation.value.computer);
    if (pairing !== PAIRING_PROTOCOL) {
      return yield* failed(
        "needs_update",
        pairing < PAIRING_PROTOCOL ? { older: other.label } : {},
      );
    }
    const computer = yield* own;
    if (other.environmentId === computer.environmentId) return yield* failed("self");
    const key = yield* codeKey(code, salt);
    const transcript: PairTranscript = {
      host: hello.fingerprint,
      joiner: identity.fingerprint,
      hostNonce,
      joinerNonce: makeNonce(),
    };
    const answer = yield* send(
      "join",
      { computer, nonce: transcript.joinerNonce, proof: proofOf(key, "join", transcript) },
      hello.fingerprint,
    );
    if (answer.status !== 200) {
      const refusal = Option.getOrUndefined(decodeRefusal(answer.body));
      if (refusal?.error !== "wrong_code") return yield* failed("code_ended");
      const { triesLeft } = refusal;
      return yield* failed("wrong_code", triesLeft === undefined ? {} : { triesLeft });
    }
    const proof = Option.getOrUndefined(decodeJoinAnswer(answer.body));
    // Whoever answered does not know the code, so it is not the computer that shows it.
    if (proof === undefined || !sameProof(proof.proof, proofOf(key, "host", transcript))) {
      return yield* failed("wrong_code");
    }
    const known = yield* stored(keys.list);
    yield* begin({
      kind: "agree",
      showedCode: false,
      other,
      fingerprint: hello.fingerprint,
      keyHash: answer.keyHash,
      secret: answer.secret,
      digits: digitsOf(key, transcript),
      replaces: replacesKnown(known, other, hello.fingerprint),
      linked: yield* workers.linkedElsewhere(other.environmentId),
      // A little longer than there, so an agreement in its last second reaches this computer.
      expiresAt: DateTime.add(yield* deadline, { seconds: 10 }),
      at: [`${at.address}:${at.port}`],
      asked: null,
      confirmed: false,
    });
  });

  const save = Effect.fnUntraced(function* (agreed: Agreeing, access: PairAccess) {
    const { environmentId } = agreed.other;
    const known = yield* stored(keys.list);
    const drops = (row: PairKeys.PairRow) =>
      row.environmentId === environmentId || row.fingerprint === agreed.fingerprint;
    const rooms = yield* Effect.forEach(known.filter(drops), relay.roomOf);
    yield* stored(
      workers.ending(
        drops,
        keys.save(
          {
            ...agreed.other,
            fingerprint: agreed.fingerprint,
            keyHash: agreed.keyHash,
            sessionId: null,
            theirSession: null,
            // Each person chose this on their own computer, for their own work.
            sendsWork: PairKeys.allowsWorkers(access),
            answersWork: PairKeys.allowsWorkers(access),
            pairedAs: agreed.other.label,
            addresses: agreed.at,
            access,
            theirAccess: access,
            pairedAt: yield* DateTime.now,
            lastSeenAt: null,
          },
          agreed.secret,
        ),
      ),
    );
    alone = false;
    for (const room of rooms) if (room !== null) yield* relay.leave(room, Effect.void);
    for (const row of known.filter(drops)) {
      if (row.environmentId !== environmentId) {
        forgetStatus(row.environmentId);
        yield* workers.leave(row.environmentId).pipe(Effect.forkIn(scope));
      }
      if (row.fingerprint !== agreed.fingerprint) {
        yield* door.drop(row.fingerprint);
        yield* routes.drop(row.fingerprint);
      }
    }
    forgetStatus(environmentId);
    yield* memory.refresh.pipe(Effect.forkIn(scope));
    yield* end({ step: "paired", environmentId });
  });

  const askResult = Effect.fnUntraced(function* (agreed: Agreeing) {
    const answer = yield* ask(hostOf(agreed), "result", { attempt: attemptOf(agreed.secret) });
    const result = Option.getOrUndefined(
      decodePairResult(answer?.status === 200 ? answer.body : undefined),
    );
    return { answer, access: result?.state === "paired" ? result.access : null };
  });

  /** Waits for the person at the computer with the code. */
  const awaitResult = Effect.fn("PairedComputers.awaitResult")(
    function* (agreed: Agreeing, asked: PairAccess) {
      while (session === agreed) {
        const { answer, access } = yield* askResult(agreed);
        if (session !== agreed) return;
        if (access !== null) {
          // Never more than this person agreed to, whatever the other side answers.
          yield* save(agreed, pairAccessRank(access) <= pairAccessRank(asked) ? access : asked);
          return yield* refresh;
        }
        if (answer?.status === 403) {
          const refusal = Option.getOrUndefined(decodeRefusal(answer.body));
          return yield* end({
            step: "failed",
            reason: refusal?.error === "declined" ? "declined" : "code_ended",
          });
        }
        yield* Effect.sleep(timing.poll);
      }
    },
    Effect.catch(({ reason }) => end({ step: "failed", reason })),
  );
  const hostOf = ({ at, fingerprint }: Agreeing) => ({ addresses: at, fingerprint });

  const confirm: PairedComputers["Service"]["confirm"] = Effect.fn("PairedComputers.confirm")(
    function* (access) {
      if (session.kind !== "agree" || session.confirmed) return yield* failed("busy");
      const agreed = session;
      if (yield* overdue(agreed)) {
        if (session === agreed) yield* end({ step: "failed", reason: "code_ended" });
        return yield* failed("code_ended");
      }
      if (agreed.showedCode) {
        if (agreed.asked === null || pairAccessRank(access) > pairAccessRank(agreed.asked)) {
          return yield* failed("busy");
        }
        agreed.confirmed = true;
        return yield* save(agreed, access).pipe(
          Effect.tapError(({ reason }) => end({ step: "failed", reason })),
        );
      }
      agreed.confirmed = true;
      agreed.asked = access;
      const answer = yield* ask(hostOf(agreed), "confirm", { access });
      if (session !== agreed) return;
      if (answer?.status !== 200) {
        const reason = answer === null ? "unreachable" : "code_ended";
        yield* end({ step: "failed", reason });
        return yield* failed(reason);
      }
      yield* publish;
      yield* awaitResult(agreed, access).pipe(Effect.forkIn(scope));
    },
  );

  const forgetDeclined = (fingerprint: string) =>
    Effect.sleep(DECLINED_GRACE).pipe(
      Effect.andThen(
        Effect.suspend(() => {
          if (declined !== fingerprint) return Effect.void;
          declined = null;
          return syncDoor;
        }),
      ),
    );

  const cancel = Effect.gen(function* () {
    const left = session;
    if (left.kind === "starting" || (left.kind === "agree" && left.showedCode && left.confirmed)) {
      return;
    }
    if (left.kind === "agree" && left.showedCode) {
      declined = left.fingerprint;
      yield* forgetDeclined(left.fingerprint).pipe(Effect.forkIn(scope));
    }
    yield* end({ step: "idle" });
    if (left.kind !== "agree" || left.showedCode) return;
    const answer = yield* ask(hostOf(left), "cancel", {});
    if (answer === null || answer.status === 200 || !left.confirmed || left.asked === null) return;
    // The other person had just agreed. Without this, only that computer would know the pair.
    if ((yield* askResult(left)).access !== null) yield* ask(hostOf(left), "remove", {});
  }).pipe(Effect.withSpan("PairedComputers.cancel"));

  const requireRow = Effect.fnUntraced(function* (environmentId: EnvironmentId) {
    const row = (yield* stored(keys.list)).find((known) => known.environmentId === environmentId);
    return row === undefined ? yield* failed("unknown_computer") : row;
  });

  if (!disabled) {
    yield* forkParked(syncDoor.pipe(Effect.andThen(keepContact)));
  }

  return PairedComputers.of({
    changes: SubscriptionRef.changes(snapshot),
    subscribe: Stream.unwrap(
      refresh.pipe(Effect.forkIn(scope), Effect.as(SubscriptionRef.changes(snapshot))),
    ),
    refresh,
    wake,
    nearby: Stream.unwrap(
      Effect.gen(function* () {
        if (disabled) return yield* failed("disabled");
        return finder.nearby(yield* stored(keys.identity), yield* own);
      }),
    ),
    showCode,
    join: Effect.fn("PairedComputers.join")(function* ({ code, address }) {
      const at = parseAddress(address);
      if (at === undefined) return yield* failed("address");
      yield* requireFree;
      yield* joinAt(code, at).pipe(Effect.ensuring(releaseStart));
    }),
    confirm,
    cancel,
    setAccess: Effect.fn("PairedComputers.setAccess")(function* (environmentId, access) {
      const row = yield* requireRow(environmentId);
      if (access === row.access) return;
      yield* stored(workers.setAccess(environmentId, access));
      if (pairAccessRank(access) < pairAccessRank(row.access)) yield* door.drop(row.fingerprint);
      yield* publish;
      yield* contact(yield* requireRow(environmentId)).pipe(
        Effect.andThen(publish),
        Effect.forkIn(scope),
      );
    }),
    setAnswersWork: Effect.fn("PairedComputers.setAnswersWork")(
      function* (environmentId, answersWork) {
        yield* stored(workers.setAnswersWork(environmentId, answersWork));
        yield* publish;
      },
    ),
    setSendsWork: Effect.fn("PairedComputers.setSendsWork")(function* (environmentId, sendsWork) {
      const row = yield* requireRow(environmentId);
      yield* stored(keys.setSendsWork(environmentId, sendsWork));
      yield* publish;
      const then = sendsWork
        ? contact(row).pipe(Effect.andThen(publish))
        : workers.leave(environmentId);
      yield* then.pipe(Effect.forkIn(scope));
    }),
    remove: Effect.fn("PairedComputers.remove")(function* (environmentId) {
      const row = yield* requireRow(environmentId);
      const told = yield* Deferred.make<void>();
      return yield* Effect.gen(function* () {
        yield* stored(forget(row, Deferred.await(told)));
        yield* door.drop(row.fingerprint);
        const answer = yield* ask(row, "remove", {});
        return { toldThere: answer?.status === 200 };
      }).pipe(Effect.ensuring(Deferred.succeed(told, undefined)));
    }),
    setRelay: Effect.fn("PairedComputers.setRelay")(function* ({ on, address: typed, word }) {
      if (disabled) return yield* failed("disabled");
      const address = typed === undefined ? undefined : PairRelay.relayAddress(typed);
      if (address === null) return yield* failed("relay_address");
      far.clear();
      yield* stored(
        relay.configure({
          on,
          address,
          word: word === undefined ? undefined : Redacted.value(word),
        }),
      );
      yield* publish;
    }),
  });
});

export const layer = Layer.effect(PairedComputers, make);
