// oxlint-disable-next-line effecttsgo/node-builtin-import -- The key is checked on the socket before a request is sent on it.
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- TLS runs over Node streams.
import type * as NodeStream from "node:stream";
import * as NodeTls from "node:tls";

import type { ByteStream, RelayLine } from "@t3tools/shared/foxLink/client";
import { tlsOver } from "@t3tools/shared/foxLink/nodeStream";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { fingerprintOf, keyHashOf, type PairIdentity } from "./pairCertificate.ts";

const CONNECT_TIMEOUT_MS = 5_000;
const RELAY_CONNECT_TIMEOUT_MS = 15_000;
/** A device that sends a byte now and then never looks idle. */
const WHOLE_TIMEOUT = Duration.seconds(20);
const MAX_ANSWER_BYTES = 64 * 1024;

/** For a request that carries more than a few words. */
export interface PairLimits {
  readonly bytes: number;
  readonly time: Duration.Duration;
}

export class PairRequestError extends Schema.TaggedError<PairRequestError>()("PairRequestError", {
  reason: Schema.Literals(["unreachable", "other_key", "bad_answer"]),
}) {
  override get message(): string {
    return `The other computer could not be asked (${this.reason}).`;
  }
}

/** Certificates are pinned or proven with the code, never checked against an authority. */
export const pairTlsOptions = ({ key, certificate }: PairIdentity) =>
  ({
    key,
    cert: certificate,
    minVersion: "TLSv1.3",
    rejectUnauthorized: false,
  }) satisfies NodeTls.ConnectionOptions;

const encodeBody = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

export interface PeerProof {
  /** The certificate the other side proved to hold. */
  readonly fingerprint: string;
  readonly keyHash: string;
  /** Known to the two ends of this connection only. */
  readonly secret: Buffer;
}

export const peerProof = (socket: NodeTls.TLSSocket): PeerProof | null => {
  const { raw, pubkey } = socket.getPeerCertificate() as Partial<NodeTls.PeerCertificate>;
  if (raw === undefined || pubkey === undefined) return null;
  return {
    fingerprint: fingerprintOf(raw),
    keyHash: keyHashOf(pubkey),
    secret: socket.exportKeyingMaterial(32, "EXPORTER-fox-pair", Buffer.alloc(0)),
  };
};

/** A way to a computer: runs the TLS that `secure` makes over its own stream. */
export type PairWay = (
  secure: (below: NodeStream.Duplex) => NodeTls.TLSSocket,
) => NodeTls.TLSSocket;

export const over =
  (stream: NodeStream.Duplex): PairWay =>
  (secure) =>
    secure(stream);
/** The way to a computer at an address. */
export const tcp =
  (host: string, port: number): PairWay =>
  (secure) =>
    secure(NodeNet.connect({ host, port, noDelay: true }));

export interface PairConnection {
  readonly socket: NodeTls.TLSSocket;
  readonly proof: PeerProof;
}

export interface PairAnswer extends PeerProof {
  readonly status: number;
  readonly body: unknown;
}

/** An encrypted connection to the computer that holds `expected`, or to any when it is left out. */
export const connect = Effect.fn("PairClient.connect")(
  (input: {
    readonly identity: PairIdentity;
    readonly via: PairWay;
    readonly expected?: string;
    readonly withinMs?: number;
  }) =>
    Effect.callback<PairConnection, PairRequestError>((resume) => {
      const fail = (reason: PairRequestError["reason"]) => {
        socket.destroy();
        resume(Effect.fail(new PairRequestError({ reason })));
      };
      const silent = () => fail("unreachable");
      const socket = input.via((below) => {
        below.on("error", silent);
        const secured = NodeTls.connect({ ...pairTlsOptions(input.identity), socket: below });
        // TLS over a stream that is no socket does not close it.
        return secured.on("close", () => below.destroy());
      });
      socket.setTimeout(input.withinMs ?? CONNECT_TIMEOUT_MS, silent);
      socket.on("error", silent);
      socket.on("close", silent);
      socket.once("secureConnect", () => {
        const proof = peerProof(socket);
        if (
          proof === null ||
          (input.expected !== undefined && proof.fingerprint !== input.expected)
        ) {
          return fail("other_key");
        }
        socket.setTimeout(0, silent);
        resume(Effect.succeed({ socket, proof }));
      });
      return Effect.sync(() => socket.destroy());
    }),
);

/** The same over the relay. It could lead to anybody, so only `expected` will do. */
export const connectOver = Effect.fn("PairClient.connectOver")(function* (
  line: RelayLine,
  input: { readonly identity: PairIdentity; readonly expected: string },
) {
  const stream = yield* Effect.callback<ByteStream, PairRequestError>((resume) => {
    const opening = line.open();
    opening.then(
      (opened) => resume(Effect.succeed(opened)),
      () => resume(Effect.fail(new PairRequestError({ reason: "unreachable" }))),
    );
    return Effect.sync(() => {
      opening.then(
        (late) => late.close(),
        () => undefined,
      );
    });
  });
  return yield* connect({
    ...input,
    via: (secure) => tlsOver(stream, secure),
    withinMs: RELAY_CONNECT_TIMEOUT_MS,
  });
});

interface PairRequest {
  readonly path: string;
  readonly body: unknown;
  readonly method?: string;
  readonly limits?: PairLimits;
}

/** The one request that a connection carries. */
export const send = Effect.fn("PairClient.send")(
  function* ({ socket, proof }: PairConnection, input: PairRequest) {
    const payload = Buffer.from(encodeBody(input.body));
    return yield* Effect.callback<PairAnswer, PairRequestError>((resume) => {
      const fail = (reason: PairRequestError["reason"]) => {
        socket.destroy();
        resume(Effect.fail(new PairRequestError({ reason })));
      };
      socket.on("close", () => fail("unreachable"));
      const sent = NodeHttp.request(
        {
          createConnection: () => socket,
          method: input.method ?? "POST",
          path: input.path,
          headers: {
            host: "fox-pair",
            "content-type": "application/json",
            "content-length": payload.length,
          },
        },
        (response) => {
          // Without a length, a cut answer and a whole one end the same way.
          const { "content-length": length, "transfer-encoding": coding } = response.headers;
          if (length === undefined && coding !== "chunked") return fail("bad_answer");
          const chunks: Array<Buffer> = [];
          let size = 0;
          response.on("data", (chunk: Buffer) => {
            size += chunk.length;
            if (size > (input.limits?.bytes ?? MAX_ANSWER_BYTES)) return fail("bad_answer");
            chunks.push(chunk);
          });
          response.on("error", () => fail("unreachable"));
          response.on("end", () => {
            if (!response.complete) return fail("unreachable");
            try {
              const body: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
              resume(Effect.succeed({ status: response.statusCode ?? 0, body, ...proof }));
            } catch {
              fail("bad_answer");
            }
            // Its goodbye first, or the other side sees a broken connection.
            socket.destroySoon();
          });
        },
      );
      sent.on("error", () => fail("unreachable"));
      sent.end(payload);
      return Effect.sync(() => socket.destroy());
    });
  },
  (answer, _connection, { limits }) =>
    answer.pipe(
      Effect.timeoutOrElse({
        duration: limits?.time ?? WHOLE_TIMEOUT,
        orElse: () => Effect.fail(new PairRequestError({ reason: "unreachable" })),
      }),
    ),
);

/**
 * One request to another computer's door, on a connection of its own. Nothing is sent before the
 * other side has shown `expected`.
 */
export const request = Effect.fn("PairClient.request")(function* (
  input: Parameters<typeof connect>[0] & PairRequest,
) {
  return yield* send(yield* connect(input), input);
});
