// oxlint-disable-next-line effecttsgo/node-builtin-import -- Types of the listener below.
import type * as NodeHttp from "node:http";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Its own TLS listener; HttpClient is the other direction.
import * as NodeHttps from "node:https";
import type * as NodeNet from "node:net";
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
import { pairTlsOptions, peerFingerprint } from "./PairClient.ts";

/** The first free one is used. The other computer learns it with the address. */
export const PAIR_PORTS = Array.from({ length: 10 }, (_, index) => 37_730 + index);
export const PAIR_PATH = "/api/pair/";

const MAX_BODY_BYTES = 16 * 1024;
const MAX_CONNECTIONS = 64;
const MAX_CONNECTIONS_PER_ADDRESS = 16;
const HANDSHAKE_TIMEOUT_MS = 5_000;
const HEADERS_TIMEOUT_MS = 5_000;
const REQUEST_TIMEOUT_MS = 120_000;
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
}>("t3/pairing/PairNetwork", {
  defaultValue: () => ({
    host: "0.0.0.0",
    ports: [...PAIR_PORTS, 0],
    addresses: null,
    group: { address: "239.255.70.79", port: 37_729 },
    beacon: Duration.seconds(1),
  }),
}) {}

export interface PairDoorRequest {
  readonly path: string;
  readonly body: unknown;
  /** The certificate the caller proved to hold. */
  readonly fingerprint: string;
}
export interface PairDoorAnswer {
  readonly status: number;
  readonly body: unknown;
}
export type PairDoorHandler = (request: PairDoorRequest) => Effect.Effect<PairDoorAnswer>;

/**
 * The only way in from the network for paired computers: TLS on private addresses, apart from the
 * server's own port. It listens only between `open` and `close`.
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
  fingerprint: string,
  handler: PairDoorHandler,
) {
  const bytes = yield* readBody(request);
  if (bytes === null) return { status: 413, body: { error: "too_large" } };
  const body = decodeBody(bytes.toString("utf8"));
  if (Option.isNone(body)) return { status: 400, body: { error: "bad_request" } };
  return yield* handler({ path: request.url ?? "", body: body.value, fingerprint });
});

const make = Effect.gen(function* () {
  const network = yield* PairNetwork;
  const interfaces = yield* HostProcess.NetworkInterfaces;
  const platform = yield* HostProcess.Platform;
  const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());
  const scope = yield* Effect.scope;
  const lock = yield* Semaphore.make(1);
  let current: { readonly server: NodeHttps.Server; readonly port: number } | null = null;
  const callers = new Map<NodeNet.Socket, string>();

  const serve = (identity: PairIdentity, handler: PairDoorHandler) => {
    const perAddress = new Map<string, number>();
    const server = NodeHttps.createServer({
      ...pairTlsOptions(identity),
      requestCert: true,
      handshakeTimeout: HANDSHAKE_TIMEOUT_MS,
      headersTimeout: HEADERS_TIMEOUT_MS,
      requestTimeout: REQUEST_TIMEOUT_MS,
      connectionsCheckingInterval: HEADERS_TIMEOUT_MS,
      maxHeaderSize: MAX_BODY_BYTES,
    });
    server.maxConnections = MAX_CONNECTIONS;
    // Before TLS starts, so an unwelcome connection costs no handshake.
    server.prependListener("connection", (socket: NodeNet.Socket) => {
      const from = socket.remoteAddress ?? "";
      const open = (perAddress.get(from) ?? 0) + 1;
      if (!acceptsPrivateNetworkConnection(socket) || open > MAX_CONNECTIONS_PER_ADDRESS) {
        socket.destroy();
        return;
      }
      perAddress.set(from, open);
      socket.once("close", () => {
        const left = (perAddress.get(from) ?? 1) - 1;
        if (left === 0) perAddress.delete(from);
        else perAddress.set(from, left);
      });
    });
    server.on("secureConnection", (socket: NodeTls.TLSSocket) => {
      const fingerprint = peerFingerprint(socket);
      if (fingerprint === null) return;
      callers.set(socket, fingerprint);
      socket.once("close", () => callers.delete(socket));
    });
    server.on("tlsClientError", (_error, socket) => socket.destroy());
    server.on("request", (request, response) => {
      const fingerprint = callers.get(request.socket);
      const path = request.url ?? "";
      if (
        fingerprint === undefined ||
        request.method !== "POST" ||
        request.headers.origin !== undefined ||
        !path.startsWith(PAIR_PATH)
      ) {
        return answer(response, refused);
      }
      void runPromise(answerPairRequest(request, fingerprint, handler)).then(
        (result) => answer(response, result),
        () => answer(response, { status: 500, body: { error: "failed" } }),
      );
    });
    return server;
  };

  const listen = (server: NodeHttps.Server, port: number) =>
    Effect.callback<number | null>((resume) => {
      const failed = () => resume(Effect.succeed(null));
      server.once("error", failed);
      server.listen(port, network.host, () => {
        server.off("error", failed);
        server.on("error", () => undefined);
        resume(Effect.succeed((server.address() as NodeNet.AddressInfo).port));
      });
    });

  const shut = Effect.gen(function* () {
    if (current === null) return;
    const { server } = current;
    current = null;
    server.close();
    // The answer that led to closing still has to leave.
    yield* Effect.sleep(CLOSE_GRACE).pipe(
      Effect.andThen(Effect.sync(() => server.closeAllConnections())),
      Effect.forkIn(scope),
    );
  });
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      current?.server.close();
      current?.server.closeAllConnections();
      current = null;
    }),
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
      for (const wanted of network.ports) {
        const server = serve(identity, handler);
        const port = yield* listen(server, wanted);
        if (port === null) continue;
        current = { server, port };
        return port;
      }
      return null;
    }, lock.withPermits(1)),
    close: shut.pipe(lock.withPermits(1)),
    drop: Effect.fn("PairDoor.drop")((fingerprint) =>
      Effect.sync(() => {
        for (const [socket, caller] of callers) if (caller === fingerprint) socket.destroy();
      }),
    ),
  });
});

export const layer = Layer.effect(PairDoor, make);
