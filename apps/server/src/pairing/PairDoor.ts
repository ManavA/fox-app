// oxlint-disable-next-line effecttsgo/node-builtin-import -- It serves connections that no Effect server accepts.
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- TLS runs over Node streams.
import type * as NodeStream from "node:stream";
import * as NodeTls from "node:tls";

import {
  PEER_LINK_THREAD_HISTORY_ROUTE,
  PEER_LINK_THREAD_ITEM_ROUTE,
  PEER_LINK_THREAD_REQUEST_ROUTE,
  PEER_LINK_THREAD_STREAM_ROUTE,
} from "@t3tools/contracts/peerLink";
import type { ByteStream } from "@t3tools/shared/foxLink/client";
import { tlsOver } from "@t3tools/shared/foxLink/nodeStream";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as HostProcess from "@t3tools/shared/HostProcess";

import { resolveBoundEndpoints } from "../environment/DirectEndpoints.ts";
import { ASSET_ROUTE_PREFIX } from "../assets/AssetAccess.ts";
import { ATTACHMENT_UPLOAD_ROUTE_PREFIX } from "../assets/AttachmentUpload.ts";
import { acceptsPrivateNetworkConnection } from "../startupAccess.ts";
import type { PairIdentity } from "./pairCertificate.ts";
import { pairOrigin } from "./PairRoutes.ts";
import { type PairLimits, type PeerProof, pairTlsOptions, peerProof } from "./PairClient.ts";

/** The first free one is used. The other computer learns it with the address. */
export const PAIR_PORTS = Array.from({ length: 10 }, (_, index) => 37_730 + index);
export const PAIR_PATH = "/api/pair/";
const WORKER_SOURCE = "worker ";
const KNOWN_SOURCE = "known ";
const isKnownSource = (source: string) =>
  source.startsWith(WORKER_SOURCE) || source.startsWith(KNOWN_SOURCE);

const MAX_BODY_BYTES = 16 * 1024;
const MAX_CONNECTIONS = 64;
const MAX_CONNECTIONS_PER_SOURCE = 16;
const TLS_TIMEOUT = Duration.seconds(3);
/** Over the relay each step takes longer. */
const RELAY_TLS_TIMEOUT = Duration.seconds(15);
const RELAY_FIRST_REQUEST = Duration.seconds(25);
const PAIR_BODY_TIMEOUT = Duration.seconds(10);
/** Notes, which only a paired computer may send. */
export const MEMORY_ROUTE = "memory";
/** A packet of fox-db has at most 4 MiB, and grows inside JSON. */
export const MEMORY_LIMITS: PairLimits = { bytes: 6 * 1024 * 1024, time: Duration.seconds(100) };
const MEMORY_BODY_TIMEOUT = Duration.seconds(40);
/** Of one computer that may start workers here, which reads a stream per chat it follows. */
const MAX_WORKER_CONNECTIONS = 128;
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

/** The server behind the door, once it is there. */
export class MainServer extends Context.Reference<() => NodeHttp.Server | undefined>(
  "t3/pairing/MainServer",
  { defaultValue: () => () => undefined },
) {}

/** All that a link to this computer uses. Each still checks the link's own token. */
const LINK_ROUTES: ReadonlyArray<readonly [method: string, path: string]> = [
  ["GET", "/.well-known/t3/environment"],
  ["POST", "/mcp"],
  ["GET", "/mcp"],
  ["DELETE", "/mcp"],
  ["POST", "/oauth/mcp/revoke"],
  ["GET", PEER_LINK_THREAD_STREAM_ROUTE],
  ["GET", PEER_LINK_THREAD_HISTORY_ROUTE],
  ["GET", PEER_LINK_THREAD_ITEM_ROUTE],
  ["GET", PEER_LINK_THREAD_REQUEST_ROUTE],
  ["POST", PEER_LINK_THREAD_REQUEST_ROUTE],
];
const LINK_ROUTE_PREFIXES: ReadonlyArray<readonly [method: string, prefix: string]> = [
  ["GET", `${ASSET_ROUTE_PREFIX}/`],
  ["POST", `${ATTACHMENT_UPLOAD_ROUTE_PREFIX}/`],
];

/** Not for a path that a server could read in two ways. */
const linkRoute = (method: string | undefined, target: string | undefined) => {
  const path = target?.split("?", 1)[0] ?? "";
  if (/\/\.{1,2}(?:\/|$)|\/\/|\\|%2e|%2f|%5c/i.test(path)) return false;
  return (
    LINK_ROUTES.some(([verb, route]) => verb === method && route === path) ||
    LINK_ROUTE_PREFIXES.some(([verb, prefix]) => verb === method && path.startsWith(prefix))
  );
};

/** What a proxy in front of this server would say. Nobody but that proxy may. */
export const isProxyHeader = (name: string) =>
  name === "forwarded" ||
  name === "cookie" ||
  name.startsWith("x-forwarded-") ||
  name.startsWith("x-real-") ||
  name.startsWith("tailscale-") ||
  name.startsWith("cf-");

export interface PairDoorRequest extends PeerProof {
  /** It came over the relay, where no code may be used, not even by a paired computer. */
  readonly relayed: boolean;
  readonly path: string;
  readonly body: unknown;
}
export interface PairDoorAnswer {
  readonly status: number;
  readonly body: unknown;
  /** The computer that asked is no longer known, so its other connections end now. */
  readonly ends?: true;
}
export interface PairDoorHandler {
  readonly answer: (request: PairDoorRequest) => Effect.Effect<PairDoorAnswer>;
  /** Whether this computer lets the one with that key start workers. */
  readonly letsWork: (fingerprint: string) => Effect.Effect<boolean>;
  readonly knows: (fingerprint: string) => Effect.Effect<boolean>;
}

/**
 * The only way in for paired computers, apart from the server's own port. It listens only between
 * `open` and `close`. Private addresses are a rule of the TCP listener. What comes over the relay
 * must show the key of the pair it came for before anything else, and has no part in pairing.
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
    /** Takes a stream that the relay brought from the computer with that key, or so it says. */
    readonly accept: (stream: ByteStream, fingerprint: string) => Effect.Effect<void>;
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

const PAIRING_STEPS = new Set(
  ["join", "confirm", "cancel", "result"].map((step) => PAIR_PATH + step),
);

/** Null when it is too large or too slow. */
const readBody = (
  request: NodeHttp.IncomingMessage,
  { bytes, time }: PairLimits = { bytes: MAX_BODY_BYTES, time: PAIR_BODY_TIMEOUT },
) =>
  Effect.callback<Buffer | null>((resume) => {
    const chunks: Array<Buffer> = [];
    let size = 0;
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size <= bytes) chunks.push(chunk);
      else resume(Effect.succeed(null));
    });
    request.on("end", () => resume(Effect.succeed(Buffer.concat(chunks))));
    request.on("error", () => resume(Effect.succeed(null)));
  }).pipe(Effect.timeoutOrElse({ duration: time, orElse: () => Effect.succeed(null) }));

const answerPairRequest = Effect.fnUntraced(function* (
  request: NodeHttp.IncomingMessage,
  proof: PeerProof,
  { handler, relayed }: { readonly handler: PairDoorHandler; readonly relayed: boolean },
) {
  if (relayed && PAIRING_STEPS.has(request.url ?? "")) return refused;
  const large =
    request.url === `${PAIR_PATH}${MEMORY_ROUTE}` && (yield* handler.knows(proof.fingerprint));
  const bytes = yield* readBody(
    request,
    large ? { bytes: MEMORY_LIMITS.bytes, time: MEMORY_BODY_TIMEOUT } : undefined,
  );
  if (bytes === null) return { status: 413, body: { error: "too_large" } };
  const body = decodeBody(bytes.toString("utf8"));
  if (Option.isNone(body)) return { status: 400, body: { error: "bad_request" } };
  return yield* handler.answer({ path: request.url ?? "", body: body.value, relayed, ...proof });
});

const make = Effect.gen(function* () {
  const network = yield* PairNetwork;
  const mainServer = yield* MainServer;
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
    readonly serve: (stream: NodeStream.Duplex, expected?: string) => NodeTls.TLSSocket;
    readonly port: number;
  } | null = null;
  const streams = new Map<NodeStream.Duplex, string>();
  /** Those that have not finished TLS, the oldest first. */
  const waiting = new Set<NodeStream.Duplex>();
  /** Those that finished TLS with a key that no paired computer has, the oldest first. */
  const strangers = new Set<NodeStream.Duplex>();
  const callers = new Map<NodeNet.Socket, PeerProof>();

  const countOf = (matches: (source: string) => boolean) => {
    let count = 0;
    for (const source of streams.values()) if (matches(source)) count += 1;
    return count;
  };

  // Before TLS starts, so an unwelcome connection costs no handshake.
  const take = (stream: NodeStream.Duplex, source: string) => {
    stream.on("error", () => stream.destroy());
    if (countOf((other) => other === source) >= MAX_CONNECTIONS_PER_SOURCE) {
      stream.destroy();
      return false;
    }
    if (countOf((other) => !isKnownSource(other)) >= MAX_CONNECTIONS) {
      // A stranger makes room first, then whoever takes longest to say who it is. So neither
      // can keep a paired computer out, which may be the one that is still saying it.
      const oldest =
        [...strangers, ...waiting].find((other) => streams.has(other)) ??
        [...streams].find(([, other]) => !isKnownSource(other))?.[0];
      oldest?.destroy();
      if (oldest !== undefined) streams.delete(oldest);
    }
    streams.set(stream, source);
    waiting.add(stream);
    stream.once("close", () => {
      streams.delete(stream);
      waiting.delete(stream);
      strangers.delete(stream);
    });
    return true;
  };

  /** Passes a link's request on to the main server, which checks its token like any other. */
  const forward = Effect.fnUntraced(function* (
    request: NodeHttp.IncomingMessage,
    response: NodeHttp.ServerResponse,
    { fingerprint }: PeerProof,
    {
      identity,
      handler,
      stream,
    }: {
      readonly identity: PairIdentity;
      readonly handler: PairDoorHandler;
      readonly stream: NodeStream.Duplex | undefined;
    },
  ) {
    const main = mainServer();
    if (main === undefined || stream === undefined || !(yield* handler.letsWork(fingerprint))) {
      return answer(response, refused);
    }
    // A known computer no longer shares the few places that strangers have.
    const source = `${WORKER_SOURCE}${fingerprint}`;
    if (streams.has(stream) && streams.get(stream) !== source) {
      if (countOf((other) => other === source) >= MAX_WORKER_CONNECTIONS) {
        return answer(response, { status: 503, body: { error: "busy" } });
      }
      streams.set(stream, source);
    }
    for (const name of Object.keys(request.headers)) {
      if (isProxyHeader(name)) delete request.headers[name];
    }
    request.headers.host = new URL(pairOrigin(identity.fingerprint)).host;
    main.emit("request", request, response);
  });

  const makeServe = (identity: PairIdentity, handler: PairDoorHandler) => {
    const secureContext = NodeTls.createSecureContext(pairTlsOptions(identity));
    const asked = new WeakSet<NodeNet.Socket>();
    const below = new WeakMap<NodeNet.Socket, NodeStream.Duplex>();
    const overRelay = new WeakSet<NodeNet.Socket>();
    const http = NodeHttp.createServer({ maxHeaderSize: MAX_BODY_BYTES });
    http.on("request", (request, response) => {
      asked.add(request.socket);
      const caller = callers.get(request.socket);
      if (caller === undefined || request.headers.origin !== undefined) {
        return answer(response, refused);
      }
      if (linkRoute(request.method, request.url)) {
        const stream = below.get(request.socket);
        void runPromise(forward(request, response, caller, { identity, handler, stream })).catch(
          () => answer(response, { status: 500, body: { error: "failed" } }),
        );
        return;
      }
      if (request.method !== "POST" || !request.url?.startsWith(PAIR_PATH)) {
        return answer(response, refused);
      }
      void runPromise(
        answerPairRequest(request, caller, { handler, relayed: overRelay.has(request.socket) }),
      ).then(
        (result) => {
          answer(response, result);
          if (result.ends !== true) return;
          for (const [socket, { fingerprint }] of callers) {
            if (fingerprint === caller.fingerprint && socket !== request.socket) socket.destroy();
          }
        },
        () => answer(response, { status: 500, body: { error: "failed" } }),
      );
    });
    return (stream: NodeStream.Duplex, expected?: string) => {
      const [tlsTimeout, firstRequest] =
        expected === undefined
          ? [TLS_TIMEOUT, network.firstRequest]
          : [RELAY_TLS_TIMEOUT, RELAY_FIRST_REQUEST];
      const socket = new NodeTls.TLSSocket(stream, {
        isServer: true,
        secureContext,
        requestCert: true,
        rejectUnauthorized: false,
      });
      below.set(socket, stream);
      if (expected !== undefined) overRelay.add(socket);
      // TLS over a stream that is no socket does not close it.
      socket.once("close", () => {
        callers.delete(socket);
        stream.destroy();
      });
      socket.on("error", () => socket.destroy());
      socket.once("secure", () => {
        waiting.delete(stream);
        const proof = peerProof(socket);
        if (expected !== undefined && proof?.fingerprint !== expected) return socket.destroy();
        if (proof !== null) callers.set(socket, proof);
        http.emit("connection", socket);
        if (proof === null) {
          if (streams.has(stream)) strangers.add(stream);
          return;
        }
        runFork(
          Effect.map(handler.knows(proof.fingerprint), (known) => {
            const source = `${KNOWN_SOURCE}${proof.fingerprint}`;
            if (!streams.has(stream) || isKnownSource(streams.get(stream)!)) return;
            if (!known) {
              strangers.add(stream);
              return;
            }
            if (countOf((other) => other === source) < MAX_CONNECTIONS_PER_SOURCE) {
              streams.set(stream, source);
            } else socket.destroy();
          }),
        );
      });
      runFork(
        Effect.sleep(tlsTimeout).pipe(
          Effect.andThen(
            Effect.sync(() => {
              if (waiting.has(stream)) stream.destroy();
            }),
          ),
        ),
      );
      // Node times headers only on a server that listens itself, and this one never does.
      runFork(
        Effect.sleep(firstRequest).pipe(
          Effect.andThen(
            Effect.sync(() => {
              if (!asked.has(socket)) socket.destroy();
            }),
          ),
        ),
      );
      return socket;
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
          if (!acceptsPrivateNetworkConnection(socket)) socket.destroy();
          else if (take(socket, socket.remoteAddress ?? "")) serve(socket);
        });
        const port = yield* listen(tcp, wanted);
        if (port === null) continue;
        current = { tcp, serve, port };
        return port;
      }
      return null;
    }, lock.withPermits(1)),
    accept: Effect.fn("PairDoor.accept")((stream, fingerprint) =>
      Effect.sync(() => {
        if (current === null) return stream.close();
        const { serve } = current;
        tlsOver(stream, (below) => {
          const taken = take(below, `relay ${fingerprint}`);
          const socket = serve(below, fingerprint);
          return taken ? socket : socket.destroy();
        });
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
