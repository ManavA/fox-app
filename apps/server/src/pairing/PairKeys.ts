import { AuthSessionId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  type PairAccess,
  pairAccessRank,
  PairComputer,
  PairedComputer,
} from "@t3tools/contracts/pairing";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as Statement from "effect/sql/Statement";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { identityOf, makeCertificate, pairName, type PairIdentity } from "./pairCertificate.ts";

const KEY_SECRET = "pair-key";

export class PairStoreError extends Schema.TaggedError<PairStoreError>()("PairStoreError", {
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return "Paired computers could not be read or saved.";
  }
}

const PairRow = Schema.Struct({
  ...PairComputer.fields,
  fingerprint: Schema.String,
  keyHash: Schema.String,
  /** What that computer signs in here with, while it may start workers. */
  sessionId: Schema.NullOr(AuthSessionId),
  /** The session that this computer's link there belongs to. */
  theirSession: Schema.NullOr(Schema.String),
  sendsWork: Schema.BooleanFromBit,
  /** Its person may answer here for the workers it started. */
  answersWork: Schema.BooleanFromBit,
  pairedAs: PairedComputer.fields.pairedAs,
  /** `address:port`, tried in order. */
  addresses: Schema.fromJsonString(Schema.Array(Schema.String)),
  access: PairedComputer.fields.access,
  theirAccess: PairedComputer.fields.theirAccess,
  pairedAt: Schema.DateTimeUtcFromString,
  lastSeenAt: Schema.NullOr(Schema.DateTimeUtcFromString),
});
export type PairRow = typeof PairRow.Type;

/** Whether the first right includes starting workers. */
export const allowsWorkers = (access: PairAccess) =>
  pairAccessRank(access) >= pairAccessRank("workers");

const decodeRows = Schema.decodeUnknownEffect(Schema.Array(PairRow));
const encodeAddresses = Schema.encodeSync(PairRow.fields.addresses);

const StoredKey = Schema.fromJsonString(
  Schema.Struct({ key: Schema.String, certificate: Schema.String }),
);
const encodeKey = Schema.encodeEffect(StoredKey);
const decodeKey = Schema.decodeEffect(StoredKey);

/** This computer's own key, and the key and rights of every paired one. */
export class PairKeys extends Context.Service<
  PairKeys,
  {
    /** Made at first use and kept. */
    readonly identity: Effect.Effect<PairIdentity, PairStoreError>;
    readonly list: Effect.Effect<ReadonlyArray<PairRow>, PairStoreError>;
    /** Replaces what was known under this id or this key. */
    readonly save: (row: PairRow, secret: Uint8Array) => Effect.Effect<void, PairStoreError>;
    /** What only this pair knows: both sides took it from the connection they paired over. */
    readonly pairSecret: (
      fingerprint: string,
    ) => Effect.Effect<Option.Option<Uint8Array>, PairStoreError>;
    readonly remove: (environmentId: EnvironmentId) => Effect.Effect<void, PairStoreError>;
    readonly setAddresses: (
      environmentId: EnvironmentId,
      addresses: ReadonlyArray<string>,
    ) => Effect.Effect<void, PairStoreError>;
    readonly setAccess: (
      environmentId: EnvironmentId,
      access: PairAccess,
    ) => Effect.Effect<void, PairStoreError>;
    readonly setSession: (
      environmentId: EnvironmentId,
      sessionId: AuthSessionId | null,
    ) => Effect.Effect<void, PairStoreError>;
    readonly setTheirSession: (
      environmentId: EnvironmentId,
      session: string | null,
    ) => Effect.Effect<void, PairStoreError>;
    readonly setSendsWork: (
      environmentId: EnvironmentId,
      sendsWork: boolean,
    ) => Effect.Effect<void, PairStoreError>;
    readonly setAnswersWork: (
      environmentId: EnvironmentId,
      answersWork: boolean,
    ) => Effect.Effect<void, PairStoreError>;
    readonly seen: (
      computer: PairComputer,
      theirAccess: PairAccess,
      at: DateTime.Utc,
    ) => Effect.Effect<void, PairStoreError>;
  }
>()("t3/pairing/PairKeys") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const stored = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(Effect.mapError((cause) => new PairStoreError({ cause })));

  const readIdentity = Effect.gen(function* () {
    const saved = yield* secrets.get(KEY_SECRET);
    if (Option.isNone(saved)) return null;
    const { key, certificate } = yield* decodeKey(new TextDecoder().decode(saved.value));
    return yield* Effect.try({
      try: () => identityOf(key, certificate),
      catch: (cause) => new PairStoreError({ cause }),
    });
  });
  const [identity] = yield* Effect.cachedInvalidateWithTTL(
    stored(
      Effect.gen(function* () {
        const saved = yield* readIdentity;
        if (saved !== null) return saved;
        const { key, certificate } = makeCertificate();
        yield* (
          secrets
            .create(KEY_SECRET, new TextEncoder().encode(yield* encodeKey({ key, certificate })))
            // Another process of this server made one first.
            .pipe(Effect.catchIf(ServerSecretStore.isSecretAlreadyExistsError, () => Effect.void))
        );
        return (yield* readIdentity)!;
      }),
    ),
    "1 minute",
  );

  const list = stored(
    sql`
      SELECT environment_id AS environmentId, key_fingerprint AS fingerprint, key_hash AS keyHash, session_id AS sessionId,
        their_session AS theirSession, sends_work AS sendsWork,
        answers_work AS answersWork, paired_as AS pairedAs,
        label, os, version,
        addresses_json AS addresses, access, their_access AS theirAccess,
        paired_at AS pairedAt, last_seen_at AS lastSeenAt
      FROM paired_computers ORDER BY label, environment_id
    `.pipe(Effect.flatMap(decodeRows)),
  );

  const secretName = (fingerprint: string) => `pair-secret-${pairName(fingerprint)}`;
  const deleteWhere = (condition: Statement.Fragment) =>
    sql<{ fingerprint: string }>`
      DELETE FROM paired_computers WHERE ${condition} RETURNING key_fingerprint AS fingerprint
    `.pipe(Effect.map((rows) => rows.map(({ fingerprint }) => fingerprint)));
  const forgetSecrets = (fingerprints: ReadonlyArray<string>) =>
    stored(
      Effect.forEach(fingerprints, (fingerprint) => secrets.remove(secretName(fingerprint)), {
        discard: true,
      }),
    );

  return PairKeys.of({
    identity,
    list,
    save: Effect.fn("PairKeys.save")(function* (row, secret) {
      yield* stored(secrets.set(secretName(row.fingerprint), secret));
      const replaced = yield* stored(
        sql.withTransaction(
          deleteWhere(sql`
            environment_id = ${row.environmentId} OR key_fingerprint = ${row.fingerprint}
          `).pipe(
            Effect.tap(
              () => sql`
                INSERT INTO paired_computers (
                  environment_id, key_fingerprint, key_hash, session_id, their_session, sends_work, answers_work, paired_as, label, os, version, addresses_json,
                  access, their_access, paired_at, last_seen_at
                ) VALUES (
                  ${row.environmentId}, ${row.fingerprint}, ${row.keyHash}, ${row.sessionId},
                  ${row.theirSession}, ${row.sendsWork ? 1 : 0},
                  ${row.answersWork ? 1 : 0}, ${row.pairedAs}, ${row.label},
                  ${row.os}, ${row.version}, ${encodeAddresses(row.addresses)}, ${row.access},
                  ${row.theirAccess}, ${DateTime.formatIso(row.pairedAt)},
                  ${row.lastSeenAt === null ? null : DateTime.formatIso(row.lastSeenAt)}
                )
              `,
            ),
          ),
        ),
      );
      yield* forgetSecrets(replaced.filter((fingerprint) => fingerprint !== row.fingerprint));
    }),
    pairSecret: Effect.fn("PairKeys.pairSecret")((fingerprint) =>
      stored(secrets.get(secretName(fingerprint))),
    ),
    remove: Effect.fn("PairKeys.remove")(function* (environmentId) {
      yield* forgetSecrets(yield* stored(deleteWhere(sql`environment_id = ${environmentId}`)));
    }),
    setAddresses: Effect.fn("PairKeys.setAddresses")((environmentId, addresses) =>
      stored(sql`
        UPDATE paired_computers SET addresses_json = ${encodeAddresses(addresses)}
        WHERE environment_id = ${environmentId}
      `),
    ),
    setAccess: Effect.fn("PairKeys.setAccess")((environmentId, access) =>
      stored(sql`
        UPDATE paired_computers SET access = ${access},
          answers_work = ${allowsWorkers(access) ? sql`answers_work` : 0}
        WHERE environment_id = ${environmentId}
      `),
    ),
    setSession: Effect.fn("PairKeys.setSession")((environmentId, sessionId) =>
      stored(sql`
        UPDATE paired_computers SET session_id = ${sessionId} WHERE environment_id = ${environmentId}
      `),
    ),
    setTheirSession: Effect.fn("PairKeys.setTheirSession")((environmentId, session) =>
      stored(sql`
        UPDATE paired_computers SET their_session = ${session} WHERE environment_id = ${environmentId}
      `),
    ),
    setSendsWork: Effect.fn("PairKeys.setSendsWork")((environmentId, sendsWork) =>
      stored(sql`
        UPDATE paired_computers SET sends_work = ${sendsWork ? 1 : 0}
        WHERE environment_id = ${environmentId}
      `),
    ),
    setAnswersWork: Effect.fn("PairKeys.setAnswersWork")((environmentId, answersWork) =>
      stored(sql`
        UPDATE paired_computers SET answers_work = ${answersWork ? 1 : 0}
        WHERE environment_id = ${environmentId}
      `),
    ),
    seen: Effect.fn("PairKeys.seen")(({ environmentId, label, os, version }, theirAccess, at) =>
      stored(sql`
        UPDATE paired_computers
        SET label = ${label}, os = ${os}, version = ${version}, their_access = ${theirAccess},
          last_seen_at = ${DateTime.formatIso(at)}
        WHERE environment_id = ${environmentId}
      `),
    ),
  });
});

export const layer = Layer.effect(PairKeys, make);
