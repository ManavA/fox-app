import { describe, expect, it, vi } from "vite-plus/test";

import {
  dropHostedPairingRequest,
  hasHostedPairingRequest,
  heldPairingToken,
  lostHostedPairingRequest,
  readHostedPairingRequest,
  takeHostedPairingRequest,
  watchHostedPairingRequest,
} from "./hostedPairing";

describe("hostedPairing", () => {
  it("reads a way through the relay, which only this browser sees", () => {
    const url = new URL(
      "https://page.example/pair#token=ABCD1234&relay=https%3A%2F%2Frelay.example&secret=c2VjcmV0&door=ZG9vcg&computer=Y29tcHV0ZXI",
    );

    expect(readHostedPairingRequest(url)).toEqual({
      host: "relay.example",
      token: "ABCD1234",
      label: "",
      invitation: {
        relay: "https://relay.example",
        secret: "c2VjcmV0",
        door: "ZG9vcg",
        computer: "Y29tcHV0ZXI",
      },
    });
  });

  it("takes the relay's secrets out of the address at the first look and keeps them", () => {
    const link =
      "https://page.example/pair#token=ABCD1234&relay=https%3A%2F%2Frelay.example&secret=c2VjcmV0&door=ZG9vcg&computer=Y29tcHV0ZXI&session=%7B%7D";
    const kept = new Map<string, string>();
    let hashChanged = () => {};
    const page = {
      sessionStorage: {
        getItem: (key: string) => kept.get(key) ?? null,
        setItem: (key: string, value: string) => void kept.set(key, value),
        removeItem: (key: string) => void kept.delete(key),
      },
      addEventListener: (_type: string, run: () => void) => void (hashChanged = run),
      removeEventListener: () => undefined,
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
        door: "ZG9vcg",
        computer: "Y29tcHV0ZXI",
        session: "{}",
      });
      expect(page.location.href).toBe("https://page.example/pair");
      expect(takeHostedPairingRequest()).toBe(first);
      expect(JSON.stringify([...kept])).not.toContain("c2VjcmV0");
      expect(lostHostedPairingRequest()).toBe(false);

      const changed = vi.fn();
      watchHostedPairingRequest(changed);
      page.location.href = link.replace("ABCD1234", "NEXT5678");
      hashChanged();
      expect(changed).toHaveBeenCalledOnce();
      expect(heldPairingToken()).toBe("NEXT5678");
      expect(page.location.href).toBe("https://page.example/pair");

      dropHostedPairingRequest();
      expect(takeHostedPairingRequest()).toBeNull();
      expect(lostHostedPairingRequest()).toBe(false);
      kept.set("fox:pairing-opened", "1");
      expect(lostHostedPairingRequest()).toBe(true);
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
