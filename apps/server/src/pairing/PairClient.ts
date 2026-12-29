// oxlint-disable-next-line effecttsgo/node-builtin-import -- The key is checked on the socket before a request is sent on it.
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- TLS runs over Node streams.
import type * as NodeStream from "node:stream";
import * as NodeTls from "node:tls";

import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { fingerprintOf, keyHashOf, type PairIdentity } from "./pairCertificate.ts";

const CONNECT_TIMEOUT_MS = 5_000;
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

/** The way to a computer at an address. TLS runs over it, as over any other stream. */
export const tcp = (host: string, port: number): NodeStream.Duplex =>
  NodeNet.connect({ host, port, noDelay: true });

export interface PairAnswer extends PeerProof {
  readonly status: number;
  readonly body: unknown;
}

/** An encrypted connection to the computer that holds `expected`, or to any when it is left out. */
export const connect = Effect.fn("PairClient.connect")(
  (input: {
    readonly identity: PairIdentity;
    /** Opens the stream below TLS. */
    readonly via: () => NodeStream.Duplex;
    readonly expected?: string;
  }) =>
    Effect.callback<
      { readonly socket: NodeTls.TLSSocket; readonly proof: PeerProof },
      PairRequestError
    >((resume) => {
      const fail = (reason: PairRequestError["reason"]) => {
        socket.destroy();
        resume(Effect.fail(new PairRequestError({ reason })));
      };
      const stream = input.via();
      stream.on("error", () => fail("unreachable"));
      const socket = NodeTls.connect({ ...pairTlsOptions(input.identity), socket: stream });
      const silent = () => fail("unreachable");
      socket.setTimeout(CONNECT_TIMEOUT_MS, silent);
      socket.on("error", silent);
      // TLS over a stream that is no socket does not close it.
      socket.on("close", () => {
        stream.destroy();
        silent();
      });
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

/**
 * One request to another computer's door, on a connection of its own. Nothing is sent before the
 * other side has shown `expected`.
 */
export const request = Effect.fn("PairClient.request")(
  function* (
    input: Parameters<typeof connect>[0] & {
      readonly path: string;
      readonly body: unknown;
      readonly method?: string;
      readonly limits?: PairLimits;
    },
  ) {
    const payload = Buffer.from(encodeBody(input.body));
    const { socket, proof } = yield* connect(input);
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
            socket.destroy();
          });
        },
      );
      sent.on("error", () => fail("unreachable"));
      sent.end(payload);
      return Effect.sync(() => socket.destroy());
    });
  },
  (answer, { limits }) =>
    answer.pipe(
      Effect.timeoutOrElse({
        duration: limits?.time ?? WHOLE_TIMEOUT,
        orElse: () => Effect.fail(new PairRequestError({ reason: "unreachable" })),
      }),
    ),
);
