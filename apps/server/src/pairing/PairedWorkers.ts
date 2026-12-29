import type { AuthMcpClientAccess } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isPairAddress, type PairAccess } from "@t3tools/contracts/pairing";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as PairKeys from "./PairKeys.ts";
import { pairOrigin } from "./PairRoutes.ts";

const LinkSession = Schema.Struct({ token: Schema.NonEmptyString, seconds: Schema.Int });
const decodeSession = Schema.decodeUnknownOption(LinkSession);

const linkAccess = (access: PairAccess): AuthMcpClientAccess | null =>
  access === "full-access"
    ? "full-access"
    : PairKeys.allowsWorkers(access)
      ? "auto-accept-edits"
      : null;

/**
 * Turns the right to start workers into the links that agents already use. Each computer signs the
 * other one in here, and links to it there. Both end with the right.
 */
export class PairedWorkers extends Context.Service<
  PairedWorkers,
  {
    /** Signs that computer in here. Null when it may not start workers. */
    readonly admit: (
      fingerprint: string,
    ) => Effect.Effect<typeof LinkSession.Type | null, PairKeys.PairStoreError>;
    /** Makes `change` to a pair and ends what that computer signed in with before. */
    readonly changing: <E>(
      environmentId: EnvironmentId,
      change: Effect.Effect<void, E>,
    ) => Effect.Effect<void, E | PairKeys.PairStoreError>;
    /** Links to that computer, or no longer, as its last answer says. */
    readonly follow: (
      row: PairKeys.PairRow,
      other: {
        /** Whether this computer was signed in there, `at` that time. */
        readonly signedIn: boolean;
        readonly at: DateTime.Utc;
        /** Asks it to sign this computer in. */
        readonly signIn: Effect.Effect<unknown>;
      },
    ) => Effect.Effect<void>;
    readonly leave: (environmentId: EnvironmentId) => Effect.Effect<void>;
  }
>()("t3/pairing/PairedWorkers") {}

const make = Effect.gen(function* () {
  const keys = yield* PairKeys.PairKeys;
  const links = yield* PeerLinks.PeerLinks;
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const admitting = yield* Semaphore.make(1);
  const linking = yield* Semaphore.make(1);
  const stored = <A, E>(effect: Effect.Effect<A, E>) =>
    effect.pipe(Effect.mapError((cause) => new PairKeys.PairStoreError({ cause })));

  const endSession = Effect.fnUntraced(function* (row: PairKeys.PairRow | undefined) {
    if (row === undefined || row.sessionId === null) return;
    yield* stored(auth.revokeSession(row.sessionId));
    yield* keys.setSession(row.environmentId, null);
  });

  const admit: PairedWorkers["Service"]["admit"] = Effect.fn("PairedWorkers.admit")(
    function* (fingerprint) {
      const row = (yield* keys.list).find((known) => known.fingerprint === fingerprint);
      const access = row === undefined ? null : linkAccess(row.access);
      if (row === undefined || access === null) return null;
      yield* endSession(row);
      const issued = yield* stored(
        auth.issueMcpClientSession({
          label: `${PeerLinks.LINK_CLIENT_NAME_PREFIX}${row.label}`,
          access,
          peerLink: true,
          client: { deviceType: "bot" },
        }),
      );
      yield* keys
        .setSession(row.environmentId, issued.sessionId)
        .pipe(Effect.onError(() => auth.revokeSession(issued.sessionId).pipe(Effect.ignore)));
      const left = DateTime.distance(yield* DateTime.now, issued.expiresAt);
      return { token: issued.token, seconds: Math.floor(Duration.toSeconds(left)) };
    },
    Effect.uninterruptible,
    admitting.withPermits(1),
  );

  const changing = Effect.fn("PairedWorkers.changing")(
    function* <E>(environmentId: EnvironmentId, change: Effect.Effect<void, E>) {
      const row = (yield* keys.list).find((known) => known.environmentId === environmentId);
      yield* change;
      yield* endSession(row);
    },
    Effect.uninterruptible,
    admitting.withPermits(1),
  );

  const leave = Effect.fn("PairedWorkers.leave")(
    function* (environmentId: EnvironmentId) {
      const link = yield* links.get(environmentId);
      if (Option.isSome(link) && link.value.urls.some(isPairAddress)) {
        yield* links.unlink(environmentId);
      }
    },
    Effect.catch((cause) =>
      Effect.logWarning("The link to a paired computer could not be removed", { cause }),
    ),
  );

  const follow: PairedWorkers["Service"]["follow"] = Effect.fn("PairedWorkers.follow")(
    function* (row, { signedIn, at, signIn }) {
      const { environmentId } = row;
      const access = linkAccess(row.theirAccess);
      if (access === null) return yield* leave(environmentId);
      const url = pairOrigin(row.fingerprint);
      const link = Option.getOrUndefined(yield* links.get(environmentId));
      if (link !== undefined && DateTime.isGreaterThan(link.expiresAt, yield* DateTime.now)) {
        const enough = link.access === access || link.access === "full-access";
        const current = link.urls.includes(url)
          ? link.access === access && (signedIn || DateTime.isGreaterThan(link.linkedAt, at))
          : // The person linked it over an encrypted way of their own.
            enough && !link.urls.some((old) => isPairAddress(old) || PeerLinks.sendsInClear(old));
        if (current) return;
      }
      const session = decodeSession(yield* signIn);
      if (Option.isNone(session)) return;
      yield* links.linkPaired(
        { environmentId, url, access },
        { access_token: session.value.token, expires_in: session.value.seconds },
      );
    },
    Effect.catch((cause) => Effect.logWarning("A paired computer could not be linked", { cause })),
    linking.withPermits(1),
  );

  return PairedWorkers.of({ admit, changing, follow, leave });
});

export const layer = Layer.effect(PairedWorkers, make);
