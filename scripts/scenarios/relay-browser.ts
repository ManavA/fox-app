import { EnvironmentHttpApi } from "@t3tools/contracts/environmentHttp";
import { setPairingTokenOnUrl, setRelayInvitationOnUrl } from "@t3tools/shared/remote";
import type { Browser } from "@e2e-dev/web";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpApiClient from "effect/http-api/HttpApiClient";

import { startWorker } from "../../infra/fox-link/testkit/localWorker.ts";
import { T3_HOME } from "../e2e.config.ts";
import { environmentId, makeState, rpcClient, runPromise } from "./t3.ts";

const encodeSession = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

/** The relay on this computer, and the link that the QR of a chat holds. */
export const relayLinkFor = async (origin: string, threadId: string) => {
  // As the hosted relay: by invitation. Only the computer has the word.
  const word = "two-devices-of-one-person-0417";
  const worker = await startWorker({ ACCESS: "invite", INVITE_COMPUTER: word });
  const link = await runPromise(
    Effect.gen(function* () {
      const rpc = yield* rpcClient(T3_HOME, origin);
      yield* rpc["pairing.setRelay"]({ on: true, address: worker.url });
      yield* rpc["pairing.setRelay"]({ word: Redacted.make(word) });
      const issued = yield* makeState(T3_HOME).cli(["auth", "session", "issue", "--token-only"]);
      const http = yield* HttpApiClient.make(EnvironmentHttpApi, { baseUrl: origin });
      const { id, credential } = yield* http.auth.pairingCredential({
        headers: { authorization: `Bearer ${issued.stdout.trim()}` },
        payload: { scopes: ["orchestration:read", "orchestration:operate"] },
      });
      const { way } = yield* rpc["pairing.offerBrowserLink"]({ pairingLinkId: id });
      if (way === null) return yield* Effect.die(new Error("The relay offered no way."));
      const page = new URL("/pair", way.page);
      const session = encodeSession({ environmentId: yield* environmentId(origin), threadId });
      return setRelayInvitationOnUrl(setPairingTokenOnUrl(page, credential), {
        ...way,
        session,
      }).toString();
    }).pipe(Effect.scoped, Effect.provide(FetchHttpClient.layer)),
  );
  return { link, stop: () => worker[Symbol.asyncDispose]() };
};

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
