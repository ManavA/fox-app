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
  type PairingSnapshot,
  type PairingStep,
} from "@t3tools/contracts/pairing";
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
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import { isPrivateNetworkAddress } from "../startupAccess.ts";
import * as MemorySync from "./MemorySync.ts";
import * as PairClient from "./PairClient.ts";
import * as PairDoor from "./PairDoor.ts";
import * as PairFinder from "./PairFinder.ts";
import * as PairKeys from "./PairKeys.ts";
import * as PairedWorkers from "./PairedWorkers.ts";
import { PairRoutes, pairOrigin } from "./PairRoutes.ts";
import {
  codeKey,
  digitsOf,
  makeCode,
  makeNonce,
  type PairTranscript,
  proofOf,
  sameProof,
} from "./pairProof.ts";

const CODE_TRIES = 5;
/** How long a declined computer may still come to hear it. */
const DECLINED_GRACE = Duration.seconds(10);
const MAX_ADDRESSES = 8;

export interface PairTimings {
  /** How long a code lives, and then how long both people have to agree. */
  readonly code: Duration.Duration;
  readonly poll: Duration.Duration;
  readonly contact: Duration.Duration;
}
export class PairTiming extends Context.Reference<PairTimings>("t3/pairing/PairTiming", {
  defaultValue: () => ({
    code: Duration.minutes(5),
    poll: Duration.seconds(1),
    contact: Duration.minutes(1),
  }),
}) {}

/** What a paired computer says of itself at each contact. */
const Greeting = Schema.Struct({
  pairing: Schema.Int,
  computer: PairComputer,
  addresses: Schema.Array(Schema.String.check(Schema.isMaxLength(64))).check(
    Schema.isMaxLength(MAX_ADDRESSES),
  ),
  /** What the hearer may do at the speaker. */
  access: PairAccess,
  /** Whether the hearer is signed in at the speaker. */
  signedIn: Schema.Boolean,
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
const decodePairResult = Schema.decodeUnknownOption(PairResult);

interface Showing {
  readonly kind: "code";
  readonly code: string;
  readonly key: Buffer;
  readonly salt: string;
  readonly nonce: string;
  readonly addresses: ReadonlyArray<string>;
  readonly expiresAt: DateTime.Utc;
  triesLeft: number;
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
    (row) => row.environmentId === computer.environmentId && row.fingerprint !== fingerprint,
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
    readonly remove: (
      environmentId: EnvironmentId,
    ) => Effect.Effect<{ readonly toldThere: boolean }, PairingError>;
  }
>()("t3/pairing/PairedComputers") {}

const make = Effect.gen(function* () {
  const keys = yield* PairKeys.PairKeys;
  const door = yield* PairDoor.PairDoor;
  const finder = yield* PairFinder.PairFinder;
  const workers = yield* PairedWorkers.PairedWorkers;
  const memory = yield* MemorySync.MemorySync;
  const routes = yield* PairRoutes;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const { managedPolicy } = yield* ServerSettings.ServerSettingsService;
  const timing = yield* PairTiming;
  const scope = yield* Effect.scope;
  const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());
  const doorLock = yield* Semaphore.make(1);
  const disabled =
    managedCapabilityDenial(managedPolicy, "linkedEnvironments") !== undefined ||
    managedCapabilityDenial(managedPolicy, "remoteClients") !== undefined;

  let session: Session = idle;
  let declined: string | null = null;
  const status = new Map<EnvironmentId, PairedComputer["status"]>();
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
        const { other, digits, showedCode, asked, confirmed, replaces, expiresAt } = current;
        return {
          step: "confirm",
          other,
          digits,
          showedCode,
          asked,
          confirmed,
          replaces,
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
        addresses: _addresses,
        ...row
      }): PairedComputer => ({
        ...row,
        status: status.get(row.environmentId) ?? "off",
      }),
    );
    yield* SubscriptionRef.set(snapshot, { step: stepOf(session), computers });
  });

  /** Asks one computer at the addresses it gave, and trusts only its saved key. */
  const ask = Effect.fn("PairedComputers.ask")(function* (
    { addresses, fingerprint }: Pick<PairKeys.PairRow, "addresses" | "fingerprint">,
    path: string,
    body: unknown,
    limits?: PairClient.PairLimits,
  ) {
    const identity = yield* keys.identity.pipe(Effect.option);
    if (Option.isNone(identity)) return null;
    for (const entry of addresses) {
      const at = parseAddress(entry);
      if (at === undefined) continue;
      const answer = yield* PairClient.request({
        identity: identity.value,
        via: () => PairClient.tcp(at.address, at.port),
        path: `${PairDoor.PAIR_PATH}${path}`,
        body,
        expected: fingerprint,
        ...(limits === undefined ? {} : { limits }),
      }).pipe(Effect.option);
      if (Option.isSome(answer)) return answer.value;
    }
    return null;
  });

  const ownAddresses = Effect.gen(function* () {
    const port = yield* door.port;
    if (port === null) return [];
    return (yield* door.addresses).slice(0, MAX_ADDRESSES).map((address) => `${address}:${port}`);
  });

  const greetingFor = Effect.fnUntraced(function* ({ access, sessionId }: PairKeys.PairRow) {
    return {
      pairing: PAIRING_PROTOCOL,
      computer: yield* own,
      addresses: yield* ownAddresses,
      access,
      signedIn: sessionId !== null,
    };
  });

  const recordGreeting = Effect.fnUntraced(function* (
    row: PairKeys.PairRow,
    { computer, addresses, access, signedIn }: typeof Greeting.Type,
  ) {
    const usable = addresses.filter((address) => parseAddress(address) !== undefined);
    if (usable.length > 0) yield* keys.setAddresses(row.environmentId, usable);
    const at = yield* DateTime.now;
    // Its key names it; the id it claims now must not move the row.
    yield* keys.seen({ ...computer, environmentId: row.environmentId }, access, at);
    status.set(row.environmentId, "on");
    const now = {
      ...row,
      theirAccess: access,
      addresses: usable.length > 0 ? usable : row.addresses,
    };
    // Not awaited: it asks that computer, which may be waiting for this answer.
    yield* workers
      .follow(now, {
        signedIn,
        at,
        signIn: Effect.map(ask(now, "link", {}), (answer) => answer?.body),
      })
      .pipe(Effect.forkIn(scope));
    yield* memory.met(row.environmentId).pipe(Effect.forkIn(scope));
  });

  const contact = Effect.fn("PairedComputers.contact")(
    function* (row: PairKeys.PairRow) {
      const answer = yield* ask(row, "hello", yield* greetingFor(row));
      const greeting = decodeGreeting(answer?.body);
      if (answer?.status === 200 && Option.isSome(greeting)) {
        yield* recordGreeting(row, greeting.value);
      } else {
        status.set(row.environmentId, answer?.status === 403 ? "removed" : "off");
      }
    },
    Effect.catch((cause) => Effect.logWarning("A paired computer could not be saved", { cause })),
  );
  const refresh = Effect.gen(function* () {
    yield* Effect.forEach(yield* rows, contact, { concurrency: 4, discard: true });
    yield* publish;
  });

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
        yield* door.close;
        return null;
      }
      const identity = yield* keys.identity.pipe(
        Effect.tapError((cause) => Effect.logWarning("The pairing key is unusable", { cause })),
        Effect.option,
      );
      return Option.isNone(identity) ? null : yield* door.open(identity.value, handle);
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

  const forget = Effect.fnUntraced(function* (row: PairKeys.PairRow) {
    yield* workers.changing(row.environmentId, keys.remove(row.environmentId));
    yield* routes.drop(row.fingerprint);
    yield* workers.leave(row.environmentId).pipe(Effect.forkIn(scope));
    status.delete(row.environmentId);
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
    const { computer, proof, nonce: joinerNonce } = join.value;
    const { fingerprint: host } = yield* keys.identity;
    const known = yield* keys.list;
    const expiresAt = yield* deadline;
    // One step from the check to the new session, so two joins cannot both spend the code.
    const outcome = yield* Effect.sync(() => {
      if (session.kind !== "code") return { answer: refuse("code_ended") };
      const { key, nonce: hostNonce } = session;
      const transcript: PairTranscript = { host, joiner: fingerprint, hostNonce, joinerNonce };
      if (!sameProof(proof, proofOf(key, "join", transcript))) {
        session.triesLeft -= 1;
        const { triesLeft } = session;
        if (triesLeft > 0) return { answer: refuse("wrong_code", { triesLeft }) };
        session = { kind: "starting" };
        return { answer: refuse("code_ended"), ended: true };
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
  const agreeingWith = (fingerprint: string) =>
    session.kind === "agree" && session.showedCode && session.fingerprint === fingerprint
      ? session
      : undefined;

  const answerPaired: PairDoor.PairDoorHandler["answer"] = Effect.fn("PairedComputers.answer")(
    function* (request) {
      const { path, body, fingerprint } = request;
      const row = (yield* keys.list).find((known) => known.fingerprint === fingerprint);
      switch (path.slice(PairDoor.PAIR_PATH.length)) {
        case "hello": {
          const greeting = decodeGreeting(body);
          if (row !== undefined && Option.isSome(greeting)) {
            yield* recordGreeting(row, greeting.value);
            yield* publish;
            return ok(yield* greetingFor(row));
          }
          const computer = yield* own;
          if (session.kind !== "code") return refuse("not_paired");
          const { salt, nonce } = session;
          return ok({ pairing: PAIRING_PROTOCOL, computer, salt, nonce });
        }
        case "join":
          return yield* answerJoin(request);
        case "confirm": {
          const wanted = decodeConfirmRequest(body);
          if (Option.isNone(wanted)) return malformed;
          const agreed = agreeingWith(fingerprint);
          if (agreed === undefined || agreed.asked !== null) return refuse("not_paired");
          agreed.asked = wanted.value.access;
          yield* publish;
          return ok({});
        }
        case "result": {
          if (agreeingWith(fingerprint) !== undefined) return ok({ state: "waiting" });
          if (declined === fingerprint) {
            declined = null;
            yield* syncDoor;
            return refuse("declined");
          }
          return row === undefined
            ? refuse("not_paired")
            : ok({ state: "paired", access: row.access });
        }
        case "cancel": {
          const agreed = agreeingWith(fingerprint);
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
          yield* forget(row);
          return ok({});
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
  yield* memory.serve((row, body) => ask(row, PairDoor.MEMORY_ROUTE, body, PairDoor.MEMORY_LIMITS));
  yield* routes.serve((origin) =>
    runPromise(
      Effect.gen(function* () {
        const row = (yield* keys.list).find((known) => pairOrigin(known.fingerprint) === origin);
        if (row === undefined) return yield* failed("unknown_computer");
        const identity = yield* keys.identity;
        for (const entry of row.addresses) {
          const at = parseAddress(entry);
          if (at === undefined) continue;
          const opened = yield* PairClient.connect({
            identity,
            via: () => PairClient.tcp(at.address, at.port),
            expected: row.fingerprint,
          }).pipe(Effect.option);
          if (Option.isSome(opened)) return opened.value.socket;
        }
        return yield* failed("unreachable");
      }),
    ),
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
        triesLeft: CODE_TRIES,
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
        via: () => PairClient.tcp(at.address, at.port),
        path: `${PairDoor.PAIR_PATH}${path}`,
        body,
        ...(expected === undefined ? {} : { expected }),
      }).pipe(Effect.mapError(() => failed("unreachable")));
    const hello = yield* send("hello", {});
    if (hello.fingerprint === identity.fingerprint) return yield* failed("self");
    const invitation = decodeInvitation(hello.body);
    if (hello.status !== 200 || Option.isNone(invitation)) return yield* failed("no_code");
    const { pairing, computer: other, salt, nonce: hostNonce } = invitation.value;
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
      expiresAt: yield* deadline,
      at: [`${at.address}:${at.port}`],
      asked: null,
      confirmed: false,
    });
  });

  const save = Effect.fnUntraced(function* (agreed: Agreeing, access: PairAccess) {
    const { environmentId } = agreed.other;
    const known = yield* stored(keys.list);
    yield* stored(
      workers.changing(
        environmentId,
        keys.save(
          {
            ...agreed.other,
            fingerprint: agreed.fingerprint,
            keyHash: agreed.keyHash,
            sessionId: null,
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
    for (const row of known) {
      if (row.environmentId === environmentId && row.fingerprint !== agreed.fingerprint) {
        yield* door.drop(row.fingerprint);
        yield* routes.drop(row.fingerprint);
      }
    }
    status.delete(environmentId);
    yield* memory.refresh.pipe(Effect.forkIn(scope));
    yield* end({ step: "paired", environmentId });
  });

  /** Waits for the person at the computer with the code. */
  const awaitResult = Effect.fn("PairedComputers.awaitResult")(
    function* (agreed: Agreeing, asked: PairAccess) {
      while (session === agreed) {
        const answer = yield* ask(hostOf(agreed), "result", {});
        if (session !== agreed) return;
        const result = Option.getOrUndefined(
          decodePairResult(answer?.status === 200 ? answer.body : undefined),
        );
        if (result?.state === "paired") {
          // Never more than this person agreed to, whatever the other side answers.
          const less = pairAccessRank(result.access) <= pairAccessRank(asked);
          yield* save(agreed, less ? result.access : asked);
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
    if (left.kind === "agree" && !left.showedCode) yield* ask(hostOf(left), "cancel", {});
  }).pipe(Effect.withSpan("PairedComputers.cancel"));

  const requireRow = Effect.fnUntraced(function* (environmentId: EnvironmentId) {
    const row = (yield* stored(keys.list)).find((known) => known.environmentId === environmentId);
    return row === undefined ? yield* failed("unknown_computer") : row;
  });

  if (!disabled) {
    yield* forkParked(
      syncDoor.pipe(
        Effect.andThen(
          Effect.gen(function* () {
            if ((yield* rows).length > 0) yield* refresh;
          }).pipe(Effect.repeat(Schedule.spaced(timing.contact))),
        ),
      ),
    );
  }

  return PairedComputers.of({
    changes: SubscriptionRef.changes(snapshot),
    subscribe: Stream.unwrap(
      refresh.pipe(Effect.forkIn(scope), Effect.as(SubscriptionRef.changes(snapshot))),
    ),
    refresh,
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
      yield* stored(workers.changing(environmentId, keys.setAccess(environmentId, access)));
      if (pairAccessRank(access) < pairAccessRank(row.access)) yield* door.drop(row.fingerprint);
      yield* publish;
      yield* contact({ ...row, access, sessionId: null }).pipe(
        Effect.andThen(publish),
        Effect.forkIn(scope),
      );
    }),
    remove: Effect.fn("PairedComputers.remove")(function* (environmentId) {
      const row = yield* requireRow(environmentId);
      yield* stored(forget(row));
      yield* door.drop(row.fingerprint);
      const answer = yield* ask(row, "remove", {});
      return { toldThere: answer?.status === 200 };
    }),
  });
});

export const layer = Layer.effect(PairedComputers, make);
