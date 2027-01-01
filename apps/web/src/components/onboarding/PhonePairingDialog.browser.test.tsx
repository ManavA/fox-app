import {
  AuthAccessReadScope,
  AuthAccessWriteScope,
  AuthStandardClientScopes,
} from "@t3tools/contracts/auth";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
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

it("says before the code that the choice replaces the access of a paired device", async () => {
  const chat = threadWithHistory("chat", 1);
  using _address = answerRpc(WS_METHODS.phoneAlertsAddress, () =>
    Effect.succeed({ state: "ready", url: "https://fox.example.ts.net/" }),
  );
  using _environment = installFakeEnvironment([chat], {
    scopes: [...AuthStandardClientScopes, AuthAccessReadScope, AuthAccessWriteScope],
  });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${chat.id}`);
  await page.getByRole("button", { name: "Open on another device" }).click();
  await expect.element(page.getByRole("radio", { name: /Watch only/u })).toBeChecked();
  await expect
    .element(
      page.getByText(
        "If this device is already paired, this choice replaces its access to this computer.",
      ),
    )
    .toBeVisible();
});
