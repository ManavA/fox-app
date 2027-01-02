import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { AnyRouter } from "@tanstack/react-router";
import { getMessages } from "gt-react";

import { retainBackgroundScope } from "./lib/backgroundActivityReporter";
import {
  closeAlertsOf,
  phoneAlertTexts,
  readPhoneId,
  readPhoneSubscription,
  savePhoneId,
  unsubscribePhone,
} from "./lib/phonePush";
import { appAtomRegistry } from "./rpc/atomRegistry";
import { phoneAlertsEnvironment } from "./state/phoneAlerts";
import { primaryServerConfigAtom } from "./state/server";
import { resolveThreadRouteTarget } from "./threadRoutes";

/**
 * Keeps this browser's alerts working: the server hears of a renewed sign-in, subscription or
 * language at each start, and a phone that someone removed on the computer stops here too.
 */
async function renewPhone(environmentId: EnvironmentId): Promise<void> {
  const id = readPhoneId();
  if (id === null) return;
  const subscription = await readPhoneSubscription();
  if (subscription === null) return savePhoneId(null);
  const result = await runAtomCommand(
    appAtomRegistry,
    phoneAlertsEnvironment.turnOn,
    { environmentId, input: { id, subscription, texts: phoneAlertTexts(await getMessages()) } },
    { reportFailure: false },
  );
  if (result._tag === "Success" && result.value.id === null) await unsubscribePhone();
}

export function startPhoneAlerts(router: AnyRouter): void {
  let release = () => {};
  let watched: string | null = null;
  // The server sends no alert about a chat that someone has open and in use.
  const watchThread = () => {
    const target = resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {});
    const ref = target?.kind === "server" ? target.threadRef : null;
    const next = ref === null ? null : `${ref.environmentId}:${ref.threadId}`;
    if (next === watched) return;
    watched = next;
    release();
    release =
      ref === null
        ? () => {}
        : retainBackgroundScope(ref.environmentId, { type: "thread", threadId: ref.threadId });
  };
  router.subscribe("onResolved", watchThread);

  if (window.desktopBridge || !("serviceWorker" in navigator)) return;
  navigator.serviceWorker.addEventListener("message", ({ data }) => {
    if (data?.type === "fox-open" && typeof data.url === "string") router.history.push(data.url);
  });
  const clearShown = async () => {
    if (readPhoneId() === null || document.visibilityState !== "visible") return;
    const worker = await navigator.serviceWorker.getRegistration("/");
    if (worker) await closeAlertsOf(router.state.location.pathname, worker);
  };
  const clear = () => void clearShown().catch(() => undefined);
  router.subscribe("onResolved", clear);
  document.addEventListener("visibilitychange", clear);
  let renewed = false;
  appAtomRegistry.subscribe(
    primaryServerConfigAtom,
    (config) => {
      if (renewed || config === null) return;
      renewed = true;
      void renewPhone(config.environment.environmentId).catch(() => undefined);
    },
    { immediate: true },
  );
}
