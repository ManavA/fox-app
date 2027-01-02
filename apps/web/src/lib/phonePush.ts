import type { PhoneAlertTexts, PhonePushSubscription } from "@t3tools/contracts/phoneAlerts";
import { msg } from "gt-react";

import { isElectron } from "../env";
import type { MessageResolver } from "../i18n/messages";

const PHONE_ID_KEY = "fox.phoneAlerts.phoneId";
/** A push service can take long to answer; past this it is not going to. */
const SUBSCRIBE_TIMEOUT_MS = 60_000;

/**
 * What stands between this browser and alerts: `desktop-app` has its own, `insecure` a page
 * without HTTPS, `install-first` an iPhone page that is not on the Home Screen, `unsupported` a
 * browser without Web Push, `blocked` the person or the system said no.
 */
export type PhonePushState =
  | "desktop-app"
  | "insecure"
  | "install-first"
  | "unsupported"
  | "blocked"
  | "ready";

interface PhoneBrowser {
  readonly isElectron: boolean;
  readonly isSecureContext: boolean;
  readonly userAgent: string;
  readonly maxTouchPoints: number;
  readonly isStandalone: boolean;
  readonly hasPush: boolean;
  readonly permission: NotificationPermission | undefined;
}

export const isApplePhone = ({
  userAgent,
  maxTouchPoints,
}: Pick<PhoneBrowser, "userAgent" | "maxTouchPoints">) =>
  // An iPad calls itself a Mac, but no Mac has a touch screen.
  /iPhone|iPad|iPod/u.test(userAgent) || (/Macintosh/u.test(userAgent) && maxTouchPoints > 1);

export function resolvePhonePushState(browser: PhoneBrowser): PhonePushState {
  if (browser.isElectron) return "desktop-app";
  if (!browser.isSecureContext) return "insecure";
  // Safari has no push at all until the page is on the Home Screen, so this comes first.
  if (isApplePhone(browser) && !browser.isStandalone) return "install-first";
  if (!browser.hasPush) return "unsupported";
  return browser.permission === "denied" ? "blocked" : "ready";
}

export const readPhonePushState = () =>
  resolvePhonePushState({
    isElectron,
    isSecureContext: window.isSecureContext,
    userAgent: navigator.userAgent,
    maxTouchPoints: navigator.maxTouchPoints,
    isStandalone: window.matchMedia("(display-mode: standalone)").matches,
    hasPush: "serviceWorker" in navigator && "PushManager" in window && "Notification" in window,
    permission: "Notification" in window ? Notification.permission : undefined,
  });

export const isTouchDevice = () => window.matchMedia("(pointer: coarse)").matches;

export const phoneAlertTexts = (m: MessageResolver): PhoneAlertTexts => ({
  completed: m(msg("Finished")),
  failed: m(msg("Failed")),
  limited: m(msg("Usage limit reached")),
  input: m(msg("Needs an answer")),
  approval: m(msg("Needs your approval")),
  guest: m(msg("Guest request")),
  watch: m(msg("A page you watch changed")),
  answered: m(msg("No longer waiting for you")),
  test: m(msg("Alerts work on this phone.")),
});

export function readPhoneId(): string | null {
  try {
    return window.localStorage.getItem(PHONE_ID_KEY);
  } catch {
    return null;
  }
}

export function savePhoneId(id: string | null): void {
  try {
    if (id === null) window.localStorage.removeItem(PHONE_ID_KEY);
    else window.localStorage.setItem(PHONE_ID_KEY, id);
  } catch {}
}

interface ShownAlerts {
  readonly getNotifications: () => Promise<
    ReadonlyArray<{ readonly data: unknown; readonly close: () => void }>
  >;
}

/** Whoever has the chat open no longer needs its alert on the lock screen. */
export async function closeAlertsOf(path: string, shown: ShownAlerts): Promise<void> {
  for (const alert of await shown.getNotifications()) {
    if ((alert.data as { url?: unknown } | null)?.url === path) alert.close();
  }
}

const toPhoneSubscription = (subscription: PushSubscription) =>
  subscription.toJSON() as PhonePushSubscription;

function usesKey(subscription: PushSubscription, publicKey: string): boolean {
  const key = subscription.options.applicationServerKey;
  if (key === null) return false;
  const text = btoa(String.fromCharCode(...new Uint8Array(key)));
  return text.replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "") === publicKey;
}

/**
 * Asks for permission and subscribes at the browser's push service. Call it from a press: an
 * iPhone ignores the question otherwise. Null when the person said no; rejects when it timed out.
 */
export async function subscribePhone(publicKey: string): Promise<PhonePushSubscription | null> {
  if ((await Notification.requestPermission()) !== "granted") return null;
  // Over the relay the site has a larger worker, which does all of this too.
  const current = await navigator.serviceWorker.getRegistration("/");
  const overRelay = current?.active?.scriptURL.endsWith("/sw-relay.js") === true;
  await navigator.serviceWorker.register(overRelay ? "/sw-relay.js" : "/sw.js");
  const { pushManager } = await navigator.serviceWorker.ready;
  const existing = await pushManager.getSubscription();
  if (existing !== null) {
    if (usesKey(existing, publicKey)) return toPhoneSubscription(existing);
    // Another Fox server at this address made it. A browser keeps one per site.
    await existing.unsubscribe();
  }
  const { promise: timedOut, reject } = Promise.withResolvers<never>();
  const timer = window.setTimeout(reject, SUBSCRIBE_TIMEOUT_MS, new Error("push service timeout"));
  try {
    return toPhoneSubscription(
      await Promise.race([
        pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: publicKey }),
        timedOut,
      ]),
    );
  } finally {
    window.clearTimeout(timer);
  }
}

/** The subscription this browser holds, without asking for anything. */
export async function readPhoneSubscription(): Promise<PhonePushSubscription | null> {
  if (readPhonePushState() !== "ready") return null;
  const registration = await navigator.serviceWorker.getRegistration("/");
  const subscription = await registration?.pushManager.getSubscription();
  return subscription ? toPhoneSubscription(subscription) : null;
}

export async function unsubscribePhone(): Promise<void> {
  savePhoneId(null);
  const registration = await navigator.serviceWorker?.getRegistration("/");
  await (await registration?.pushManager.getSubscription())?.unsubscribe();
}
