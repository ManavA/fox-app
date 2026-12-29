// oxlint-disable-next-line effecttsgo/node-builtin-import -- The key is checked on the socket before a request is sent on it.
import * as NodeHttp from "node:http";
import * as NodeTls from "node:tls";

import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { fingerprintOf, type PairIdentity } from "./pairCertificate.ts";

const CONNECT_TIMEOUT_MS = 5_000;
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_ANSWER_BYTES = 64 * 1024;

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

export const peerFingerprint = (socket: NodeTls.TLSSocket): string | null => {
  const { raw } = socket.getPeerCertificate() as Partial<NodeTls.PeerCertificate>;
  return raw === undefined ? null : fingerprintOf(raw);
};

export interface PairAnswer {
  readonly status: number;
  readonly body: unknown;
  readonly fingerprint: string;
}

/**
 * One request to another computer's door. It goes straight there, never through a proxy, and
 * nothing is sent before the other side has shown `expected`.
 */
export const request = Effect.fn("PairClient.request")(
  (input: {
    readonly identity: PairIdentity;
    readonly address: string;
    readonly port: number;
    readonly path: string;
    readonly body: unknown;
    readonly expected?: string;
    readonly method?: string;
  }) =>
    Effect.callback<PairAnswer, PairRequestError>((resume) => {
      const fail = (reason: PairRequestError["reason"]) => {
        socket.destroy();
        resume(Effect.fail(new PairRequestError({ reason })));
      };
      const socket = NodeTls.connect({
        ...pairTlsOptions(input.identity),
        host: input.address,
        port: input.port,
      });
      socket.setTimeout(CONNECT_TIMEOUT_MS, () => fail("unreachable"));
      socket.on("error", () => fail("unreachable"));
      socket.once("secureConnect", () => {
        const fingerprint = peerFingerprint(socket);
        if (
          fingerprint === null ||
          (input.expected !== undefined && fingerprint !== input.expected)
        ) {
          return fail("other_key");
        }
        socket.setTimeout(REQUEST_TIMEOUT_MS);
        const payload = Buffer.from(JSON.stringify(input.body));
        const sent = NodeHttp.request(
          {
            createConnection: () => socket,
            method: input.method ?? "POST",
            path: input.path,
            headers: {
              host: `${input.address}:${input.port}`,
              "content-type": "application/json",
              "content-length": payload.length,
            },
          },
          (response) => {
            const chunks: Array<Buffer> = [];
            let size = 0;
            response.on("data", (chunk: Buffer) => {
              size += chunk.length;
              if (size > MAX_ANSWER_BYTES) return fail("bad_answer");
              chunks.push(chunk);
            });
            response.on("error", () => fail("unreachable"));
            response.on("end", () => {
              socket.destroy();
              try {
                const body: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
                resume(Effect.succeed({ status: response.statusCode ?? 0, body, fingerprint }));
              } catch {
                fail("bad_answer");
              }
            });
          },
        );
        sent.on("error", () => fail("unreachable"));
        sent.end(payload);
      });
      return Effect.sync(() => socket.destroy());
    }),
);
