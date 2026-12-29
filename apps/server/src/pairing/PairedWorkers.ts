import type { AuthMcpClientAccess } from "@t3tools/contracts/auth";
import { type AuthSessionId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isPairAddress, type PairAccess, pairAccessRank } from "@t3tools/contracts/pairing";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import { LINK_CLIENT_NAME_PREFIX } from "../auth/WorkOrigin.ts";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as PairKeys from "./PairKeys.ts";
import { pairOrigin } from "./PairRoutes.ts";

/** One computer that never answers may hold up only its own link, and not for long. */
const FOLLOW_TIMEOUT = Duration.seconds(30);

const LinkSession = Schema.Struct({
  token: Schema.NonEmptyString,
  seconds: Schema.Int,
  session: Schema.String,
});
const decodeSession = Schema.decodeUnknownOption(LinkSession);

const linkAccess = (access: PairAccess): AuthMcpClientAccess | null =>
  access === "full-access"
    ? "full-access"
    : PairKeys.allowsWorkers(access)
      ? "auto-accept-edits"
      : null;

export interface EndedWork {
  readonly sessionId: AuthSessionId;
  readonly work: "all" | "full-access";
}

interface Answer {
  /** The live session that computer keeps for this one. */
  readonly session: string | null;
  /** Asks it to sign this computer in. */
  readonly signIn: Effect.Effect<unknown>;
}

/**
 * Turns the right to start workers into the links that agents already use. Each computer signs the
 * other one in here, and links to it there if its own person sends work there. A pair keeps one
 * session while it may start workers, so running work stays its own when the access changes.
 */
export class PairedWorkers extends Context.Service<
  PairedWorkers,
  {
    /** Signs that computer in here. Null when it may not start workers. */
    readonly admit: (
      fingerprint: string,
    ) => Effect.Effect<typeof LinkSession.Type | null, PairKeys.PairStoreError>;
    /** That computer's session here, while it is good. */
    readonly sessionOf: (row: PairKeys.PairRow) => Effect.Effect<AuthSessionId | null>;
    readonly setAccess: (
      environmentId: EnvironmentId,
      access: PairAccess,
    ) => Effect.Effect<void, PairKeys.PairStoreError>;
    readonly setAnswersWork: (
      environmentId: EnvironmentId,
      answersWork: boolean,
    ) => Effect.Effect<void, PairKeys.PairStoreError>;
    /**
     * Runs `answer` if the person at the computer with this session may answer here for its
     * workers. That right cannot end halfway, and two answers never run together.
     */
    readonly whileAnswering: <A, E, R>(
      sessionId: AuthSessionId,
      answer: Effect.Effect<A, E, R>,
    ) => Effect.Effect<Option.Option<A>, E | PairKeys.PairStoreError, R>;
    /** Ends all that the pairs that `drops` names had here, then drops them with `change`. */
    readonly ending: <E>(
      drops: (row: PairKeys.PairRow) => boolean,
      change: Effect.Effect<void, E>,
    ) => Effect.Effect<void, E | PairKeys.PairStoreError>;
    /** Work here that has to stop, because its session ended or lost full access. */
    readonly ended: Stream.Stream<EndedWork>;
    /** Links to that computer, or no longer, as both sides want. */
    readonly follow: (environmentId: EnvironmentId, answer: Answer) => Effect.Effect<void>;
    readonly leave: (environmentId: EnvironmentId) => Effect.Effect<void>;
    /** Whether the person already linked a computer with this id another way. */
    readonly linkedElsewhere: (environmentId: EnvironmentId) => Effect.Effect<boolean>;
  }
>()("t3/pairing/PairedWorkers") {}

const make = Effect.gen(function* () {
  const keys = yield* PairKeys.PairKeys;
  const links = yield* PeerLinks.PeerLinks;
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const admitting = yield* Semaphore.make(1);
  const endedWork = yield* PubSub.unbounded<EndedWork>();
  const linking = new Map<EnvironmentId, Semaphore.Semaphore>();
  /** The last answer of a computer whose link is being worked on. */
  const next = new Map<EnvironmentId, Answer>();
  const stored = <A, E>(effect: Effect.Effect<A, E>) =>
    effect.pipe(Effect.mapError((cause) => new PairKeys.PairStoreError({ cause })));

  const publishEnded = (sessions: ReadonlyArray<AuthSessionId>) =>
    PubSub.publishAll(
      endedWork,
      sessions.map((sessionId) => ({ sessionId, work: "all" as const })),
    );
  const endSession = Effect.fnUntraced(function* (sessionId: AuthSessionId | null) {
    if (sessionId === null) return;
    yield* publishEnded(yield* stored(auth.pairedSession.end(sessionId)));
  });

  const admit: PairedWorkers["Service"]["admit"] = Effect.fn("PairedWorkers.admit")(
    function* (fingerprint) {
      const row = (yield* keys.list).find((known) => known.fingerprint === fingerprint);
      const access = row === undefined ? null : linkAccess(row.access);
      if (row === undefined || access === null) return null;
      const answer = Effect.fnUntraced(function* (
        session: AuthSessionId,
        token: string,
        expiresAt: DateTime.DateTime,
      ) {
        const left = DateTime.distance(yield* DateTime.now, expiresAt);
        return { token, seconds: Math.floor(Duration.toSeconds(left)), session };
      });
      if (row.sessionId !== null) {
        const again = yield* stored(auth.pairedSession.reissue(row.sessionId));
        if (again !== null) return yield* answer(row.sessionId, again.token, again.expiresAt);
        yield* endSession(row.sessionId);
      }
      const issued = yield* stored(
        auth.issueMcpClientSession({
          label: `${LINK_CLIENT_NAME_PREFIX}${row.label}`,
          access,
          peerLink: true,
          paired: true,
          client: { deviceType: "bot" },
        }),
      );
      yield* keys
        .setSession(row.environmentId, issued.sessionId)
        .pipe(Effect.onError(() => auth.revokeSession(issued.sessionId).pipe(Effect.ignore)));
      return yield* answer(issued.sessionId, issued.token, issued.expiresAt);
    },
    Effect.uninterruptible,
    admitting.withPermits(1),
  );

  const setAccess: PairedWorkers["Service"]["setAccess"] = Effect.fn("PairedWorkers.setAccess")(
    function* (environmentId, access) {
      const row = (yield* keys.list).find((known) => known.environmentId === environmentId);
      if (row === undefined) return;
      const { sessionId } = row;
      const session = linkAccess(access);
      const change = keys.setAccess(environmentId, access);
      if (session === null) {
        yield* endSession(sessionId);
        yield* change;
        return yield* keys.setSession(environmentId, null);
      }
      const apply =
        sessionId === null
          ? Effect.void
          : stored(auth.pairedSession.setAccess(sessionId, session)).pipe(
              Effect.flatMap(publishEnded),
              Effect.andThen(
                session === "full-access"
                  ? Effect.void
                  : PubSub.publish(endedWork, { sessionId, work: "full-access" as const }),
              ),
            );
      // A failure between the two steps must leave less, not more.
      const less = pairAccessRank(access) < pairAccessRank(row.access);
      yield* less ? apply.pipe(Effect.andThen(change)) : change.pipe(Effect.andThen(apply));
    },
    Effect.uninterruptible,
    admitting.withPermits(1),
  );

  const sessionOf: PairedWorkers["Service"]["sessionOf"] = Effect.fn("PairedWorkers.sessionOf")(
    function* ({ sessionId }) {
      return sessionId !== null && (yield* auth.pairedSession.isActive(sessionId))
        ? sessionId
        : null;
    },
  );

  const whileAnswering: PairedWorkers["Service"]["whileAnswering"] = Effect.fn(
    "PairedWorkers.whileAnswering",
  )(function* <A, E, R>(sessionId: AuthSessionId, answer: Effect.Effect<A, E, R>) {
    const row = (yield* keys.list).find((known) => known.sessionId === sessionId);
    if (row?.answersWork !== true || (yield* sessionOf(row)) === null) return Option.none<A>();
    return Option.some(yield* answer);
  }, admitting.withPermits(1));

  const lockOf = (environmentId: EnvironmentId) => {
    const known = linking.get(environmentId);
    if (known !== undefined) return known;
    const lock = Semaphore.makeUnsafe(1);
    linking.set(environmentId, lock);
    return lock;
  };

  const leave: PairedWorkers["Service"]["leave"] = Effect.fn("PairedWorkers.leave")(
    function* (environmentId) {
      const link = yield* links.get(environmentId);
      if (Option.isSome(link) && link.value.urls.some(isPairAddress)) {
        yield* links.unlink(environmentId);
      }
    },
    Effect.catch((cause) =>
      Effect.logWarning("The link to a paired computer could not be removed", { cause }),
    ),
    (effect, environmentId) => lockOf(environmentId).withPermits(1)(effect),
  );

  const ending: PairedWorkers["Service"]["ending"] = Effect.fn("PairedWorkers.ending")(
    function* <E>(drops: (row: PairKeys.PairRow) => boolean, change: Effect.Effect<void, E>) {
      const dropped = (yield* keys.list).filter(drops);
      yield* Effect.forEach(dropped, ({ sessionId }) => endSession(sessionId), { discard: true });
      yield* change;
    },
    Effect.uninterruptible,
    admitting.withPermits(1),
  );

  /** The pair as it is now, and the access its link should have. */
  const wanted = Effect.fnUntraced(function* (environmentId: EnvironmentId) {
    const row = (yield* keys.list).find((known) => known.environmentId === environmentId);
    if (row === undefined) return null;
    return { row, access: row.sendsWork ? linkAccess(row.theirAccess) : null };
  });

  const settle = Effect.fnUntraced(function* (environmentId: EnvironmentId, answer: Answer) {
    const before = yield* wanted(environmentId);
    const link = Option.getOrUndefined(yield* links.get(environmentId));
    // Another way of linking is the person's own, and its id is only what that computer claims.
    if (link !== undefined && !link.urls.every(isPairAddress)) return true;
    if (before === null || before.access === null) return false;
    const { row, access } = before;
    const url = pairOrigin(row.fingerprint);
    if (
      link !== undefined &&
      link.urls.includes(url) &&
      link.access === access &&
      answer.session !== null &&
      answer.session === row.theirSession &&
      DateTime.isGreaterThan(link.expiresAt, yield* DateTime.now)
    ) {
      return true;
    }
    const session = decodeSession(yield* answer.signIn);
    if (Option.isNone(session)) return true;
    const after = yield* wanted(environmentId);
    if (after?.access !== access || after.row.fingerprint !== row.fingerprint) return true;
    yield* links.linkPaired(
      { environmentId, url, access },
      { access_token: session.value.token, expires_in: session.value.seconds },
    );
    yield* keys.setTheirSession(environmentId, session.value.session);
    return true;
  });

  const follow: PairedWorkers["Service"]["follow"] = Effect.fn("PairedWorkers.follow")(
    function* (environmentId, answer) {
      const busy = next.has(environmentId);
      next.set(environmentId, answer);
      if (busy) return;
      yield* Effect.gen(function* () {
        for (;;) {
          const latest = next.get(environmentId)!;
          const stays = yield* settle(environmentId, latest).pipe(
            Effect.timeout(FOLLOW_TIMEOUT),
            Effect.catch((cause) =>
              Effect.logWarning("A paired computer could not be linked", { cause }).pipe(
                Effect.as(true),
              ),
            ),
            lockOf(environmentId).withPermits(1),
          );
          if (!stays) yield* leave(environmentId);
          if (next.get(environmentId) === latest) return;
        }
      }).pipe(Effect.ensuring(Effect.sync(() => next.delete(environmentId))));
    },
  );

  return PairedWorkers.of({
    admit,
    sessionOf,
    setAccess,
    setAnswersWork: Effect.fn("PairedWorkers.setAnswersWork")(
      (environmentId, answersWork) => keys.setAnswersWork(environmentId, answersWork),
      admitting.withPermits(1),
    ),
    whileAnswering,
    ending,
    ended: Stream.fromPubSub(endedWork),
    follow,
    leave,
    linkedElsewhere: Effect.fn("PairedWorkers.linkedElsewhere")((environmentId) =>
      links.get(environmentId).pipe(
        Effect.map((link) => Option.isSome(link) && !link.value.urls.every(isPairAddress)),
        Effect.orElseSucceed(() => false),
      ),
    ),
  });
});

export const layer = Layer.effect(PairedWorkers, make);
