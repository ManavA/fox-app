import type * as NodeTls from "node:tls";

import { isPairAddress, PAIR_HOST_SUFFIX } from "@t3tools/contracts/pairing";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";

import { loadUndici } from "../outboundHttp.ts";
import { pairName } from "./pairCertificate.ts";

const MAX_CONNECTIONS = 64;

/** A paired computer's own origin. It names the key, so it stays when the addresses change. */
export const pairOrigin = (fingerprint: string) =>
  `https://p-${pairName(fingerprint)}${PAIR_HOST_SUFFIX}`;

type OpenRoute = (origin: string) => Promise<NodeTls.TLSSocket>;

/** Carries this server's requests for `pairOrigin` addresses over the pair's own connection. */
export class PairRoutes extends Context.Service<
  PairRoutes,
  {
    /** `refused` hears of a computer that no longer takes this one's sign-in. */
    readonly serve: (
      open: OpenRoute,
      refused: (origin: string) => Effect.Effect<void>,
    ) => Effect.Effect<void>;
    /** Ends every connection to that computer. */
    readonly drop: (fingerprint: string) => Effect.Effect<void>;
  }
>()("t3/pairing/PairRoutes") {}

const make = Effect.gen(function* () {
  const http = yield* HttpClient.HttpClient;
  const undici = loadUndici();
  const open = new Map<NodeTls.TLSSocket, string>();
  let route: OpenRoute = () => Promise.reject(new Error("No computer is paired."));
  let tellRefused: (origin: string) => Effect.Effect<void> = () => Effect.void;
  const dispatcher = yield* Effect.acquireRelease(
    Effect.sync(
      () =>
        new undici.Agent({
          allowH2: false,
          connections: MAX_CONNECTIONS,
          connect: ({ hostname }, callback) => {
            const origin = `https://${hostname}`;
            route(origin).then(
              (socket) => {
                open.set(socket, origin);
                socket.once("close", () => open.delete(socket));
                callback(null, socket);
              },
              (error: Error) => callback(error, null),
            );
          },
        }),
    ),
    (agent) => Effect.promise(() => agent.destroy()),
  );
  const pairFetch = ((input, init) =>
    undici.fetch(
      input as Parameters<typeof undici.fetch>[0],
      { ...init, dispatcher } as Parameters<typeof undici.fetch>[1],
    )) as typeof globalThis.fetch;

  return Context.make(
    PairRoutes,
    PairRoutes.of({
      serve: Effect.fn("PairRoutes.serve")((next, refused) =>
        Effect.sync(() => {
          route = next;
          tellRefused = refused;
        }),
      ),
      drop: Effect.fn("PairRoutes.drop")((fingerprint) =>
        Effect.sync(() => {
          const origin = pairOrigin(fingerprint);
          for (const [socket, to] of open) if (to === origin) socket.destroy();
        }),
      ),
    }),
  ).pipe(
    Context.add(
      HttpClient.HttpClient,
      HttpClient.transform(http, (response, { url }) =>
        isPairAddress(url)
          ? response.pipe(
              Effect.provideService(FetchHttpClient.Fetch, pairFetch),
              Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
              Effect.tap(({ status }) =>
                status === 401 ? tellRefused(new URL(url).origin) : Effect.void,
              ),
            )
          : response,
      ),
    ),
  );
});

/** The HTTP client of this server, which also reaches paired computers. */
export const layer = Layer.effectContext(make).pipe(Layer.provide(FetchHttpClient.layer));
