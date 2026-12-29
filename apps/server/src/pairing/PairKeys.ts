// oxlint-disable-next-line effecttsgo/node-builtin-import -- Effect Crypto has no X.509 parser.
import * as NodeCrypto from "node:crypto";

import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type PairAccess, PairComputer, PairedComputer } from "@t3tools/contracts/pairing";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { fingerprintOf, makeCertificate, type PairIdentity } from "./pairCertificate.ts";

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
  /** `address:port`, tried in order. */
  addresses: Schema.fromJsonString(Schema.Array(Schema.String)),
  access: PairedComputer.fields.access,
  theirAccess: PairedComputer.fields.theirAccess,
  pairedAt: Schema.DateTimeUtcFromString,
  lastSeenAt: Schema.NullOr(Schema.DateTimeUtcFromString),
});
export type PairRow = typeof PairRow.Type;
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
    readonly save: (row: PairRow) => Effect.Effect<void, PairStoreError>;
    readonly remove: (environmentId: EnvironmentId) => Effect.Effect<void, PairStoreError>;
    readonly setAddresses: (
      environmentId: EnvironmentId,
      addresses: ReadonlyArray<string>,
    ) => Effect.Effect<void, PairStoreError>;
    readonly setAccess: (
      environmentId: EnvironmentId,
      access: PairAccess,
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
    const { raw } = yield* Effect.try({
      try: () => new NodeCrypto.X509Certificate(certificate),
      catch: (cause) => new PairStoreError({ cause }),
    });
    return { key, certificate, fingerprint: fingerprintOf(raw) };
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
      SELECT environment_id AS environmentId, key_fingerprint AS fingerprint, label, os, version,
        addresses_json AS addresses, access, their_access AS theirAccess,
        paired_at AS pairedAt, last_seen_at AS lastSeenAt
      FROM paired_computers ORDER BY label, environment_id
    `.pipe(Effect.flatMap(decodeRows)),
  );

  return PairKeys.of({
    identity,
    list,
    save: Effect.fn("PairKeys.save")((row) =>
      stored(
        sql.withTransaction(
          sql`
            DELETE FROM paired_computers
            WHERE environment_id = ${row.environmentId} OR key_fingerprint = ${row.fingerprint}
          `.pipe(
            Effect.andThen(sql`
              INSERT INTO paired_computers (
                environment_id, key_fingerprint, label, os, version, addresses_json, access,
                their_access, paired_at, last_seen_at
              ) VALUES (
                ${row.environmentId}, ${row.fingerprint}, ${row.label}, ${row.os}, ${row.version},
                ${encodeAddresses(row.addresses)}, ${row.access}, ${row.theirAccess},
                ${DateTime.formatIso(row.pairedAt)},
                ${row.lastSeenAt === null ? null : DateTime.formatIso(row.lastSeenAt)}
              )
            `),
          ),
        ),
      ),
    ),
    remove: Effect.fn("PairKeys.remove")((environmentId) =>
      stored(sql`DELETE FROM paired_computers WHERE environment_id = ${environmentId}`),
    ),
    setAddresses: Effect.fn("PairKeys.setAddresses")((environmentId, addresses) =>
      stored(sql`
        UPDATE paired_computers SET addresses_json = ${encodeAddresses(addresses)}
        WHERE environment_id = ${environmentId}
      `),
    ),
    setAccess: Effect.fn("PairKeys.setAccess")((environmentId, access) =>
      stored(sql`
        UPDATE paired_computers SET access = ${access} WHERE environment_id = ${environmentId}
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
