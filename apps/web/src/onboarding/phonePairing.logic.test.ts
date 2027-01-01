import type { AuthAccessSnapshot } from "@t3tools/contracts/auth";
import type { PhoneAlertAddress } from "@t3tools/contracts/phoneAlerts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { bestPhoneWay, pairingState, phoneWays, type PairingCode } from "./phonePairing.logic";

const missing = (
  state: "no-tailscale" | "tailscale-off" | "not-shared",
  waitsFor?: "sign-in" | "approval",
): PhoneAlertAddress => ({
  state,
  command: "tailscale serve",
  servePort: 8443,
  ...(waitsFor === undefined ? {} : { waitsFor }),
});
const closed = { mode: "local-only", endpointUrl: null } as const;
const open = { mode: "network-accessible", endpointUrl: "http://192.168.1.20:3773" } as const;
const ready: PhoneAlertAddress = { state: "ready", url: "https://fox.tail.ts.net/" };

describe("ways to reach this computer", () => {
  it("starts with a way that works now, the same network before Tailscale", () => {
    const best = (exposure: typeof open | typeof closed | null, address: PhoneAlertAddress) =>
      bestPhoneWay(phoneWays({ exposure, address, pageUrl: null }));
    expect(best(open, ready)).toBe("network");
    expect(best(closed, ready)).toBe("tailscale");
    expect(best(closed, missing("tailscale-off", "sign-in"))).toBe("network");
    // Without the desktop app Fox cannot open itself to the network.
    expect(best(null, missing("no-tailscale"))).toBe("tailscale");
  });

  it("tells signed out from switched off and from waiting for an administrator", () => {
    const tailscale = (address: PhoneAlertAddress | null) =>
      phoneWays({ exposure: closed, address, pageUrl: null }).tailscale.state;
    expect(tailscale(null)).toBe("checking");
    expect(tailscale(missing("tailscale-off", "sign-in"))).toBe("signed-out");
    expect(tailscale(missing("tailscale-off", "approval"))).toBe("needs-approval");
    expect(tailscale(missing("tailscale-off"))).toBe("off");
  });

  it("uses the address of the page itself unless only this computer can open it", () => {
    const network = (pageUrl: string) =>
      phoneWays({ exposure: null, address: null, pageUrl }).network;
    expect(network("http://192.168.1.20:3773/welcome")).toEqual({
      state: "ready",
      url: "http://192.168.1.20:3773",
    });
    expect(network("http://localhost:3773/welcome")).toEqual({ state: "unavailable" });
    expect(network("http://127.0.0.1:3773/")).toEqual({ state: "unavailable" });
  });
});

describe("a pairing code", () => {
  const session = (id: string, label: string, current = false) =>
    ({
      sessionId: id,
      subject: "client",
      scopes: [],
      method: "bearer-access-token",
      client: { label, deviceType: "mobile" },
      issuedAt: DateTime.makeUnsafe("2027-01-01T10:00:00Z"),
      expiresAt: DateTime.makeUnsafe("2027-02-01T10:00:00Z"),
      lastConnectedAt: null,
      connected: true,
      current,
    }) as unknown as AuthAccessSnapshot["clientSessions"][number];
  const access = (
    links: ReadonlyArray<string>,
    ...sessions: AuthAccessSnapshot["clientSessions"]
  ) =>
    ({
      pairingLinks: links.map((id) => ({ id })),
      clientSessions: sessions,
    }) as unknown as AuthAccessSnapshot;
  const code: PairingCode = {
    id: "link",
    credential: "secret",
    expiresAtMs: 1_000,
    sessionsBefore: new Set(["desktop", "old-phone"]),
  };
  const before = [session("desktop", "Desktop", true), session("old-phone", "Old phone")];

  it("names the phone once the code was used", () => {
    expect(pairingState(code, access(["link"], ...before), 0)).toEqual({ state: "waiting" });
    expect(pairingState(code, access([], ...before, session("new", "My iPhone")), 0)).toEqual({
      state: "joined",
      name: "My iPhone",
      connected: true,
    });
  });

  it("does not call a phone connected before it is", () => {
    const phone = { ...session("new", "My iPhone"), connected: false };
    expect(pairingState(code, access([], ...before, phone), 2_000)).toEqual({
      state: "joined",
      name: "My iPhone",
      connected: false,
    });
  });

  it("does not take a device that came in another way for the phone", () => {
    const other = access(["link"], ...before, session("new", "Laptop"));
    expect(pairingState(code, other, 0)).toEqual({ state: "waiting" });
  });

  it("expires, but not after a phone joined with it", () => {
    expect(pairingState(code, access(["link"], ...before), 1_000)).toEqual({ state: "expired" });
    expect(
      pairingState(code, access([], ...before, session("new", "My iPhone")), 2_000).state,
    ).toBe("joined");
  });
});
