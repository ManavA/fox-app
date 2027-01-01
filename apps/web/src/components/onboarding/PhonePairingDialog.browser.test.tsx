import {
  AuthAccessReadScope,
  AuthAccessWriteScope,
  AuthStandardClientScopes,
} from "@t3tools/contracts/auth";
import { PAIRING_PROTOCOL, type PairingSnapshot } from "@t3tools/contracts/pairing";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/components/ChatView";
import "~/index.css";
import {
  answerRpc,
  ENVIRONMENT_ID,
  type FakeDriver,
  installFakeEnvironment,
  threadWithHistory,
} from "../../../test/fakeEnvironment";
import { openApp } from "../../../test/openApp";

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- The socket is the only fake layer.
vi.mock("../../../../../packages/client-runtime/src/connection/driver.ts", async (original) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    original<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

const relaySnapshot = (on: boolean): PairingSnapshot => ({
  step: { step: "idle" },
  computers: [],
  relay: {
    on,
    address: "https://relay.example",
    hasWord: false,
    state: "off",
    until: null,
    browserPage: true,
    ...(on ? { browsers: true as const } : {}),
  },
});

const pairingTime = Date.parse("2026-12-30T12:00:00Z");
const pairingPosts = {
  "/api/auth/pairing-token": () => ({
    id: "example-pairing",
    credential: "example-token",
    expiresAt: "2026-12-30T12:05:00Z",
  }),
  "/api/auth/pairing-links/revoke": () => ({ revoked: true }),
};

it("opts in from the recovery prompt and explains when the relay is at capacity", async () => {
  const chat = threadWithHistory("chat", 1);
  let enableCount = 0;
  const enabled = Deferred.makeUnsafe<void>();
  using _address = answerRpc(WS_METHODS.phoneAlertsAddress, () =>
    Effect.succeed({ state: "no-tailscale" }),
  );
  using _pairing = answerRpc(WS_METHODS.pairingSubscribe, () =>
    Stream.concat(
      Stream.make(relaySnapshot(false)),
      Stream.fromEffect(Deferred.await(enabled).pipe(Effect.as(relaySnapshot(true)))),
    ),
  );
  using _relay = answerRpc(WS_METHODS.pairingSetRelay, (input: { on: boolean }) =>
    Effect.gen(function* () {
      expect(input).toEqual({ on: true });
      enableCount++;
      yield* Deferred.succeed(enabled, undefined);
    }),
  );
  using _offer = answerRpc(WS_METHODS.pairingOfferBrowserLink, () =>
    Effect.succeed({ way: null, why: "limit" }),
  );
  using _environment = installFakeEnvironment([chat], {
    pairing: PAIRING_PROTOCOL,
    scopes: [...AuthStandardClientScopes, AuthAccessReadScope, AuthAccessWriteScope],
    posts: pairingPosts,
  });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${chat.id}`);
  using _now = vi.spyOn(Date, "now").mockReturnValue(pairingTime);
  await page.getByRole("button", { name: "Open on another device" }).click();
  const connect = page.getByRole("button", { name: "Connect from anywhere" });
  await expect.element(connect).toBeVisible();
  await expect
    .element(page.getByText(/which devices connect, when, their IP addresses/))
    .toBeVisible();
  expect(enableCount).toBe(0);
  await connect.click();
  await expect.element(page.getByRole("radio", { name: /Watch only/u })).toBeChecked();
  expect(enableCount).toBe(1);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect
    .element(page.getByText("The relay takes no more for now. Try again later."))
    .toBeVisible();
});

it("uses a direct code first and explains that the choice replaces existing access", async () => {
  const chat = threadWithHistory("chat", 1);
  using _address = answerRpc(WS_METHODS.phoneAlertsAddress, () =>
    Effect.succeed({ state: "ready", url: "https://fox.example.ts.net/" }),
  );
  let relayOffers = 0;
  using _pairing = answerRpc(WS_METHODS.pairingSubscribe, () => Stream.make(relaySnapshot(true)));
  using _relay = answerRpc(WS_METHODS.pairingOfferBrowserLink, () =>
    Effect.sync(() => {
      relayOffers++;
      return { way: null, why: "off" };
    }),
  );
  using _environment = installFakeEnvironment([chat], {
    pairing: PAIRING_PROTOCOL,
    scopes: [...AuthStandardClientScopes, AuthAccessReadScope, AuthAccessWriteScope],
    posts: pairingPosts,
  });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${chat.id}`);
  using _now = vi.spyOn(Date, "now").mockReturnValue(pairingTime);
  await page.getByRole("button", { name: "Open on another device" }).click();
  await expect.element(page.getByRole("radio", { name: /Watch only/u })).toBeChecked();
  await expect
    .element(
      page.getByText(
        "If this device is already paired, this choice replaces its access to this computer.",
      ),
    )
    .toBeVisible();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect.element(page.getByText("Works through Tailscale")).toBeVisible();
  expect(relayOffers).toBe(0);
  await expect.element(page.getByRole("button", { name: "Connect from anywhere" })).toBeVisible();
});
