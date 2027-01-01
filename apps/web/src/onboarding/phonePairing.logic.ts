import { clientSessionName } from "@t3tools/client-runtime/environment-access";
import type { AuthAccessSnapshot } from "@t3tools/contracts/auth";
import type { DesktopServerExposureState } from "@t3tools/contracts/ipc";
import type { PhoneAlertAddress } from "@t3tools/contracts/phoneAlerts";
import { isLocalLoopbackHost } from "@t3tools/shared/hostClassification";

export type PhoneWayKind = "network" | "tailscale";

export interface PhoneWays {
  readonly network:
    | { readonly state: "ready"; readonly url: string }
    /** `closed`: only this computer can open Fox, until the person allows more. */
    | { readonly state: "closed" | "no-network" | "unavailable" };
  readonly tailscale:
    | { readonly state: "ready"; readonly url: string }
    | {
        readonly state: "not-shared";
        readonly command: string;
        readonly servePort: number | undefined;
      }
    | {
        readonly state:
          | "checking"
          | "not-installed"
          | "signed-out"
          | "needs-approval"
          | "off"
          | "no-certificates";
      };
}

function networkWay(
  exposure: Pick<DesktopServerExposureState, "mode" | "endpointUrl"> | null,
  pageUrl: string | null,
): PhoneWays["network"] {
  if (exposure !== null) {
    if (exposure.mode === "local-only") return { state: "closed" };
    return exposure.endpointUrl === null
      ? { state: "no-network" }
      : { state: "ready", url: exposure.endpointUrl };
  }
  if (pageUrl === null) return { state: "unavailable" };
  const { hostname, origin } = new URL(pageUrl);
  return isLocalLoopbackHost(hostname) ? { state: "unavailable" } : { state: "ready", url: origin };
}

function tailscaleWay(address: PhoneAlertAddress | null): PhoneWays["tailscale"] {
  switch (address?.state) {
    case undefined:
      return { state: "checking" };
    case "ready":
      return { state: "ready", url: address.url };
    case "no-tailscale":
      return { state: "not-installed" };
    case "no-certificates":
      return { state: "no-certificates" };
    case "not-shared":
      return { state: "not-shared", command: address.command, servePort: address.servePort };
    case "tailscale-off":
      if (address.waitsFor === "sign-in") return { state: "signed-out" };
      return { state: address.waitsFor === "approval" ? "needs-approval" : "off" };
  }
}

/** How a phone can reach this computer, and what each way still needs. */
export const phoneWays = (input: {
  /** From the desktop app, which alone can open Fox to the network. Null elsewhere. */
  readonly exposure: Pick<DesktopServerExposureState, "mode" | "endpointUrl"> | null;
  /** Null while it is being read. */
  readonly address: PhoneAlertAddress | null;
  /** This page's own address, in a browser. */
  readonly pageUrl: string | null;
}): PhoneWays => ({
  network: networkWay(input.exposure, input.pageUrl),
  tailscale: tailscaleWay(input.address),
});

/** One that works now, else the one with the least left to do. */
export function bestPhoneWay({ network, tailscale }: PhoneWays): PhoneWayKind {
  if (network.state === "ready") return "network";
  if (tailscale.state === "ready") return "tailscale";
  return network.state === "closed" ? "network" : "tailscale";
}

export interface PairingCode {
  readonly id: string;
  readonly credential: string;
  readonly expiresAtMs: number;
  /** Devices that were in before, so that the new one stands out. */
  readonly sessionsBefore: ReadonlySet<string>;
}

export type PairingState =
  | { readonly state: "waiting" | "expired" }
  | { readonly state: "joined"; readonly name: string; readonly connected: boolean };

export function pairingState(
  code: PairingCode,
  access: AuthAccessSnapshot,
  nowMs: number,
): PairingState {
  const used = !access.pairingLinks.some(({ id }) => id === code.id);
  const phone = access.clientSessions.find(
    ({ sessionId, current }) => !current && !code.sessionsBefore.has(sessionId),
  );
  if (used && phone !== undefined) {
    return { state: "joined", name: clientSessionName(phone), connected: phone.connected };
  }
  return { state: nowMs >= code.expiresAtMs ? "expired" : "waiting" };
}
