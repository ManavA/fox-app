import { DEFAULT_HOSTED_APP_URL } from "@t3tools/shared/connectAuth";

import {
  getPairingTokenFromUrl,
  readRelayInvitation,
  stripPairingTokenFromUrl,
  type RelayInvitation,
} from "@t3tools/shared/remote";

export interface HostedPairingRequest {
  readonly host: string;
  readonly token: string;
  readonly label: string;
  /** Set when the computer is in another network; `host` is the relay then. */
  readonly invitation?: RelayInvitation;
}

export type HostedAppChannel = "latest" | "nightly";

export function configuredHostedAppUrl(): string {
  return import.meta.env.VITE_HOSTED_APP_URL?.trim() || DEFAULT_HOSTED_APP_URL;
}

function configuredBackendUrl(): string {
  return import.meta.env.VITE_HTTP_URL?.trim() || import.meta.env.VITE_WS_URL?.trim() || "";
}

function configuredHostedAppChannel(): HostedAppChannel | null {
  const channel = import.meta.env.VITE_HOSTED_APP_CHANNEL?.trim().toLowerCase();
  return channel === "latest" || channel === "nightly" ? channel : null;
}

function originFromUrl(value: string): string | null {
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

export function isHostedStaticApp(url?: URL): boolean {
  if (configuredBackendUrl()) {
    return false;
  }

  if (configuredHostedAppChannel()) {
    return true;
  }

  if (url === undefined && (typeof window === "undefined" || window.location === undefined)) {
    return false;
  }

  const hostedOrigin = originFromUrl(configuredHostedAppUrl());
  return hostedOrigin !== null && (url ?? new URL(window.location.href)).origin === hostedOrigin;
}

export function readHostedPairingRequest(
  url: URL = new URL(window.location.href),
): HostedPairingRequest | null {
  const host = url.searchParams.get("host")?.trim() ?? "";
  const token = getPairingTokenFromUrl(url)?.trim() ?? "";
  const label = url.searchParams.get("label")?.trim() ?? "";

  const invitation = readRelayInvitation(url);
  if (token && invitation) {
    return { host: URL.parse(invitation.relay)?.host ?? "", token, label, invitation };
  }

  if (!host || !token) {
    return null;
  }

  return {
    host,
    token,
    label,
  } satisfies HostedPairingRequest;
}

let heldRequest: HostedPairingRequest | null = null;
/** The person went on to another page. */
export const dropHostedPairingRequest = () => void (heldRequest = null);
/**
 * The request of this page. One for the relay holds secrets, so the first look takes them out of
 * the address, where history and every script could read them, and keeps them here.
 */
export function takeHostedPairingRequest(): HostedPairingRequest | null {
  const request = readHostedPairingRequest();
  if (request?.invitation === undefined) return request ?? heldRequest;
  heldRequest = request;
  const clean = stripPairingTokenFromUrl(new URL(window.location.href));
  window.history.replaceState(window.history.state, document.title, clean);
  return request;
}

export function hasHostedPairingRequest(url: URL = new URL(window.location.href)): boolean {
  return readHostedPairingRequest(url) !== null;
}

export function buildHostedChannelSelectionUrl(input: {
  readonly channel: HostedAppChannel;
}): string {
  const url = new URL("/__t3code/channel", configuredHostedAppUrl());
  url.searchParams.set("channel", input.channel);
  return url.toString();
}
