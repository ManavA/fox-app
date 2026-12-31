import { describe, expect, it } from "vite-plus/test";

import { hasHostedPairingRequest, readHostedPairingRequest } from "./hostedPairing";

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
