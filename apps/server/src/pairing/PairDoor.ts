// oxlint-disable-next-line effecttsgo/node-builtin-import -- It serves connections that no Effect server accepts.
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- TLS runs over Node streams.
import type * as NodeStream from "node:stream";
import * as NodeTls from "node:tls";

import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as HostProcess from "@t3tools/shared/HostProcess";

import { resolveBoundEndpoints } from "../environment/DirectEndpoints.ts";
import { acceptsPrivateNetworkConnection } from "../startupAccess.ts";
import type { PairIdentity } from "./pairCertificate.ts";
import { type PeerProof, pairTlsOptions, peerProof } from "./PairClient.ts";

/** The first free one is used. The other computer learns it with the address. */
export const PAIR_PORTS = Array.from({ length: 10 }, (_, index) => 37_730 + index);
export const PAIR_PATH = "/api/pair/";

const MAX_BODY_BYTES = 16 * 1024;
const MAX_CONNECTIONS = 64;
const MAX_CONNECTIONS_PER_SOURCE = 16;
const PAIR_BODY_TIMEOUT = Duration.seconds(10);
const CLOSE_GRACE = Duration.seconds(1);

const decodeBody = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

export class PairNetwork extends Context.Reference<{
  readonly host: string;
  readonly ports: ReadonlyArray<number>;
  /** This computer's own addresses; null reads the network interfaces. */
  readonly addresses: (() => ReadonlyArray<string>) | null;
  /** Where a computer that shows a code says so. */
  readonly group: { readonly address: string; readonly port: number };
  readonly beacon: Duration.Duration;
  /** How long a connection may take until its first request. */
  readonly firstRequest: Duration.Duration;
}>("t3/pairing/PairNetwork", {
  defaultValue: () => ({
    host: "0.0.0.0",
    ports: [...PAIR_PORTS, 0],
    addresses: null,
    group: { address: "239.255.70.79", port: 37_729 },
    beacon: Duration.seconds(1),
    firstRequest: Duration.seconds(10),
  }),
}) {}

export interface PairDoorRequest extends PeerProof {
  readonly path: string;
  readonly body: unknown;
}
export interface PairDoorAnswer {
  readonly status: number;
  readonly body: unknown;
}
export type PairDoorHandler = (request: PairDoorRequest) => Effect.Effect<PairDoorAnswer>;

/**
 * The only way in for paired computers, apart from the server's own port. It listens only between
 * `open` and `close`. Private addresses are a rule of the TCP listener; TLS and the key check are
 * the same for every stream.
 */
export class PairDoor extends Context.Service<
  PairDoor,
  {
    readonly port: Effect.Effect<number | null>;
    readonly addresses: Effect.Effect<ReadonlyArray<string>>;
    /** Opens it, or keeps it open. Null when no port could be had. */
    readonly open: (
      identity: PairIdentity,
      handler: PairDoorHandler,
    ) => Effect.Effect<number | null>;
    readonly close: Effect.Effect<void>;
    /** Takes a stream that came another way. `source` shares one limit of connections. */
    readonly accept: (stream: NodeStream.Duplex, source: string) => Effect.Effect<void>;
    /** Ends every connection of one computer. */
    readonly drop: (fingerprint: string) => Effect.Effect<void>;
  }
>()("t3/pairing/PairDoor") {}

const answer = (response: NodeHttp.ServerResponse, { status, body }: PairDoorAnswer) => {
  if (response.headersSent || response.destroyed) return;
  const payload = Buffer.from(JSON.stringify(body));
  response.writeHead(status, {
    "content-type": "application/json",
    "content-length": payload.length,
    "cache-control": "no-store",
    connection: "close",
  });
  response.end(payload);
};

const refused: PairDoorAnswer = { status: 403, body: { error: "not_paired" } };

/** Null when it is too large or too slow. */
const readBody = (request: NodeHttp.IncomingMessage) =>
  Effect.callback<Buffer | null>((resume) => {
    const chunks: Array<Buffer> = [];
    let size = 0;
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size <= MAX_BODY_BYTES) chunks.push(chunk);
      else resume(Effect.succeed(null));
    });
    request.on("end", () => resume(Effect.succeed(Buffer.concat(chunks))));
    request.on("error", () => resume(Effect.succeed(null)));
  }).pipe(
    Effect.timeoutOrElse({ duration: PAIR_BODY_TIMEOUT, orElse: () => Effect.succeed(null) }),
  );

const answerPairRequest = Effect.fnUntraced(function* (
  request: NodeHttp.IncomingMessage,
  proof: PeerProof,
  handler: PairDoorHandler,
) {
  const bytes = yield* readBody(request);
  if (bytes === null) return { status: 413, body: { error: "too_large" } };
  const body = decodeBody(bytes.toString("utf8"));
  if (Option.isNone(body)) return { status: 400, body: { error: "bad_request" } };
  return yield* handler({ path: request.url ?? "", body: body.value, ...proof });
});

const make = Effect.gen(function* () {
  const network = yield* PairNetwork;
  const interfaces = yield* HostProcess.NetworkInterfaces;
  const platform = yield* HostProcess.Platform;
  const scope = yield* Effect.scope;
  const context = yield* Effect.context<never>();
  const runPromise = Effect.runPromiseWith(context);
  const runFork = (effect: Effect.Effect<void>) =>
    Effect.runForkWith(context)(Effect.forkIn(effect, scope));
  const lock = yield* Semaphore.make(1);
  let current: {
    readonly tcp: NodeNet.Server;
    readonly serve: (stream: NodeStream.Duplex) => void;
    readonly port: number;
  } | null = null;
  const streams = new Map<NodeStream.Duplex, string>();
  const callers = new Map<NodeNet.Socket, PeerProof>();

  // Before TLS starts, so an unwelcome connection costs no handshake.
  const take = (
    serve: (stream: NodeStream.Duplex) => void,
    stream: NodeStream.Duplex,
    source: string,
  ) => {
    let fromSource = 0;
    for (const other of streams.values()) if (other === source) fromSource += 1;
    stream.on("error", () => stream.destroy());
    if (streams.size >= MAX_CONNECTIONS || fromSource >= MAX_CONNECTIONS_PER_SOURCE) {
      stream.destroy();
      return;
    }
    streams.set(stream, source);
    stream.once("close", () => streams.delete(stream));
    serve(stream);
  };

  const makeServe = (identity: PairIdentity, handler: PairDoorHandler) => {
    const secureContext = NodeTls.createSecureContext(pairTlsOptions(identity));
    const asked = new WeakSet<NodeNet.Socket>();
    const http = NodeHttp.createServer({ maxHeaderSize: MAX_BODY_BYTES });
    http.on("request", (request, response) => {
      asked.add(request.socket);
      const caller = callers.get(request.socket);
      if (
        caller === undefined ||
        request.method !== "POST" ||
        request.headers.origin !== undefined ||
        !request.url?.startsWith(PAIR_PATH)
      ) {
        return answer(response, refused);
      }
      void runPromise(answerPairRequest(request, caller, handler)).then(
        (result) => answer(response, result),
        () => answer(response, { status: 500, body: { error: "failed" } }),
      );
    });
    return (stream: NodeStream.Duplex) => {
      const socket = new NodeTls.TLSSocket(stream, {
        isServer: true,
        secureContext,
        requestCert: true,
        rejectUnauthorized: false,
      });
      // TLS over a stream that is no socket does not close it.
      socket.once("close", () => {
        callers.delete(socket);
        stream.destroy();
      });
      socket.on("error", () => socket.destroy());
      socket.once("secure", () => {
        const proof = peerProof(socket);
        if (proof !== null) callers.set(socket, proof);
        http.emit("connection", socket);
      });
      // Node times headers only on a server that listens itself, and this one never does.
      runFork(
        Effect.sleep(network.firstRequest).pipe(
          Effect.andThen(
            Effect.sync(() => {
              if (!asked.has(socket)) socket.destroy();
            }),
          ),
        ),
      );
    };
  };

  const listen = (tcp: NodeNet.Server, port: number) =>
    Effect.callback<number | null>((resume) => {
      const failed = () => resume(Effect.succeed(null));
      tcp.once("error", failed);
      tcp.listen(port, network.host, () => {
        tcp.off("error", failed);
        tcp.on("error", () => undefined);
        resume(Effect.succeed((tcp.address() as NodeNet.AddressInfo).port));
      });
    });

  const endStreams = Effect.sync(() => {
    for (const stream of streams.keys()) stream.destroy();
  });
  const shut = Effect.gen(function* () {
    if (current === null) return;
    current.tcp.close();
    current = null;
    const old = [...streams.keys()];
    // The answer that led to closing still has to leave.
    yield* Effect.sleep(CLOSE_GRACE).pipe(
      Effect.andThen(
        Effect.sync(() => {
          for (const stream of old) stream.destroy();
        }),
      ),
      Effect.forkIn(scope),
    );
  });
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      current?.tcp.close();
      current = null;
    }).pipe(Effect.andThen(endStreams)),
  );

  return PairDoor.of({
    port: Effect.sync(() => current?.port ?? null),
    addresses: Effect.sync(() => {
      if (network.addresses !== null) return network.addresses();
      return resolveBoundEndpoints({
        platform,
        host: "0.0.0.0",
        port: current?.port ?? 0,
        interfaces: interfaces(),
      }).map(({ httpBaseUrl }) => new URL(httpBaseUrl).hostname);
    }),
    open: Effect.fn("PairDoor.open")(function* (identity, handler) {
      if (current !== null) return current.port;
      const serve = makeServe(identity, handler);
      for (const wanted of network.ports) {
        const tcp = NodeNet.createServer({ noDelay: true }, (socket) => {
          if (acceptsPrivateNetworkConnection(socket)) {
            take(serve, socket, socket.remoteAddress ?? "");
          } else socket.destroy();
        });
        const port = yield* listen(tcp, wanted);
        if (port === null) continue;
        current = { tcp, serve, port };
        return port;
      }
      return null;
    }, lock.withPermits(1)),
    accept: Effect.fn("PairDoor.accept")((stream, source) =>
      Effect.sync(() => {
        if (current === null) stream.destroy();
        else take(current.serve, stream, source);
      }),
    ),
    close: shut.pipe(lock.withPermits(1)),
    drop: Effect.fn("PairDoor.drop")((fingerprint) =>
      Effect.sync(() => {
        for (const [socket, caller] of callers) {
          if (caller.fingerprint === fingerprint) socket.destroy();
        }
      }),
    ),
  });
});

export const layer = Layer.effect(PairDoor, make);
