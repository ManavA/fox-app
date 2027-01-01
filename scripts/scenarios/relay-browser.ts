import { EnvironmentHttpApi } from "@t3tools/contracts/environmentHttp";
import type { PairingRelayInput } from "@t3tools/contracts/pairing";
import { setPairingTokenOnUrl, setRelayInvitationOnUrl } from "@t3tools/shared/remote";
import type { Browser } from "@e2e-dev/web";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpApiClient from "effect/http-api/HttpApiClient";

import { startLocalWrangler } from "../../infra/fox-link/testkit/wranglerLocal.ts";
import { T3_HOME } from "../e2e.config.ts";
import { environmentId, makeState, rpcClient, runPromise } from "./t3.ts";

const encodeSession = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

export const configureRelay = (origin: string, input: PairingRelayInput) =>
  runPromise(
    Effect.gen(function* () {
      const rpc = yield* rpcClient(T3_HOME, origin);
      yield* rpc["pairing.setRelay"](input);
    }).pipe(Effect.scoped),
  );

export const browserLinkFor = (origin: string, threadId: string, label?: string) =>
  runPromise(
    Effect.gen(function* () {
      const rpc = yield* rpcClient(T3_HOME, origin);
      const issued = yield* makeState(T3_HOME).cli(["auth", "session", "issue", "--token-only"]);
      const http = yield* HttpApiClient.make(EnvironmentHttpApi, { baseUrl: origin });
      const { id, credential } = yield* http.auth.pairingCredential({
        headers: { authorization: `Bearer ${issued.stdout.trim()}` },
        payload: {
          scopes: ["orchestration:read", "orchestration:operate"],
          ...(label ? { label } : {}),
        },
      });
      const { way, why } = yield* rpc["pairing.offerBrowserLink"]({ pairingLinkId: id });
      if (way === null) return { link: null, why };
      const page = new URL("/pair", way.page);
      const session = encodeSession({ environmentId: yield* environmentId(origin), threadId });
      const link = setRelayInvitationOnUrl(setPairingTokenOnUrl(page, credential), {
        ...way,
        session,
      }).toString();
      return { link };
    }).pipe(Effect.scoped, Effect.provide(FetchHttpClient.layer)),
  );

/** An existing invited computer can still make a link for its phone. */
export const relayLinkFor = async (origin: string, threadId: string) => {
  const word = "two-devices-of-one-person-0417";
  const worker = await startLocalWrangler({ INVITE_COMPUTER: word });
  const stop = () => worker[Symbol.asyncDispose]();
  try {
    await configureRelay(origin, { on: true, address: worker.url });
    await configureRelay(origin, { word: Redacted.make(word) });
    const { link, why } = await browserLinkFor(origin, threadId);
    if (link === null) throw new Error(`The relay offered no way: ${why}`);
    return { link, stop };
  } catch (cause) {
    await stop();
    throw cause;
  }
};
export const removeBrowser = (origin: string, label: string) =>
  runPromise(
    Effect.gen(function* () {
      const rpc = yield* rpcClient(T3_HOME, origin);
      const access = yield* rpc.subscribeAuthAccess({}).pipe(Stream.runHead);
      if (Option.isNone(access) || access.value.type !== "snapshot") return false;
      const session = access.value.payload.clientSessions.find(
        ({ client }) => client.label === label,
      );
      if (session === undefined) return false;
      const issued = yield* makeState(T3_HOME).cli(["auth", "session", "issue", "--token-only"]);
      const http = yield* HttpApiClient.make(EnvironmentHttpApi, { baseUrl: origin });
      const { revoked } = yield* http.auth.revokeClient({
        headers: { authorization: `Bearer ${issued.stdout.trim()}` },
        payload: { sessionId: session.sessionId },
      });
      return revoked;
    }).pipe(Effect.scoped, Effect.provide(FetchHttpClient.layer)),
  );

/**
 * Makes the page's origin one that serves only the app, as the hosted app is. Requests that a page
 * in another network could not make are refused and returned.
 */
export const withoutLocalServer = async (browser: Browser, page: string) => {
  const direct: Array<string> = [];
  await browser.route(/\/connectAuth\.ts/, async (route) => {
    const response = await route.fetch();
    const body = (await response.text()).replace("https://app.t3.codes", new URL(page).origin);
    await route.fulfill({ status: 200, contentType: "text/javascript", body });
  });
  await browser.route(
    /^[^/]+\/\/[^/]+\/(?:api|oauth|ws|\.well-known)(?:\/|\?|$)/,
    async (route) => {
      direct.push(route.request.url);
      await route.abort();
    },
  );
  return direct;
};
