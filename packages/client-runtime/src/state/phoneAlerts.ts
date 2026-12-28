import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

export function createPhoneAlertsEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    /** Read again while shown: a phone turns alerts on, or a test message arrives, elsewhere. */
    status: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:phone-alerts:status",
      tag: WS_METHODS.phoneAlertsStatus,
      staleTimeMs: 0,
      refreshIntervalMs: 2_000,
    }),
    /** Read again while shown, because the person sets up Tailscale in another app. */
    address: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:phone-alerts:address",
      tag: WS_METHODS.phoneAlertsAddress,
      staleTimeMs: 0,
      refreshIntervalMs: 5_000,
    }),
    /** Signs in while mounted; unmounting cancels. */
    tailscaleSignIn: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:phone-alerts:tailscale-sign-in",
      tag: WS_METHODS.phoneAlertsTailscaleSignIn,
      idleTtlMs: 0,
      completeWhen: ({ state }) =>
        state === "signed-in" || state === "failed" || state === "timed-out",
    }),
    turnOn: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:phone-alerts:turn-on",
      tag: WS_METHODS.phoneAlertsTurnOn,
    }),
    remove: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:phone-alerts:remove",
      tag: WS_METHODS.phoneAlertsRemove,
    }),
    setOptions: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:phone-alerts:set-options",
      tag: WS_METHODS.phoneAlertsSetOptions,
    }),
    test: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:phone-alerts:test",
      tag: WS_METHODS.phoneAlertsTest,
    }),
  };
}
