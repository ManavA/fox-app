import { describe, expect, it, vi } from "vite-plus/test";

import {
  dropHostedPairingRequest,
  hasHostedPairingRequest,
  readHostedPairingRequest,
  takeHostedPairingRequest,
} from "./hostedPairing";

describe("hostedPairing", () => {
  it("reads a way through the relay, which only this browser sees", () => {
    const url = new URL(
      "https://page.example/pair#token=ABCD1234&relay=https%3A%2F%2Frelay.example&secret=c2VjcmV0",
    );

    expect(readHostedPairingRequest(url)).toEqual({
      host: "relay.example",
      token: "ABCD1234",
      label: "",
      invitation: { relay: "https://relay.example", secret: "c2VjcmV0" },
    });
  });

  it("takes the relay's secrets out of the address at the first look and keeps them", () => {
    const link =
      "https://page.example/pair#token=ABCD1234&relay=https%3A%2F%2Frelay.example&secret=c2VjcmV0&session=%7B%7D";
    const page = {
      location: { href: link },
      history: {
        state: null,
        replaceState: (_state: unknown, _title: string, next: URL) =>
          void (page.location.href = next.toString()),
      },
    };
    vi.stubGlobal("window", page);
    vi.stubGlobal("document", { title: "" });
    try {
      const first = takeHostedPairingRequest();
      expect(first?.invitation).toEqual({
        relay: "https://relay.example",
        secret: "c2VjcmV0",
        session: "{}",
      });
      expect(page.location.href).toBe("https://page.example/pair");
      expect(takeHostedPairingRequest()).toBe(first);
      dropHostedPairingRequest();
      expect(takeHostedPairingRequest()).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("reads hosted pairing host and query token parameters", () => {
    const url = new URL("https://app.t3.codes/pair?host=100.64.1.2:3773&token=ABCD1234");

    expect(readHostedPairingRequest(url)).toEqual({
      host: "100.64.1.2:3773",
      token: "ABCD1234",
      label: "",
    });
    expect(hasHostedPairingRequest(url)).toBe(true);
  });
});
