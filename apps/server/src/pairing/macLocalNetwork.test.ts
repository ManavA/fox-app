import * as Effect from "effect/Effect";
import { expect, it } from "@effect/vitest";

import { blocksLocalNetwork, type Try } from "./macLocalNetwork.ts";

const wifi = (address: string, netmask = "255.255.255.0") => ({
  en0: [
    {
      address,
      netmask,
      family: "IPv4" as const,
      internal: false,
      mac: "00:00:00:00:00:00",
      cidr: null,
    },
  ],
});
const refusedAtOnce: Try = { code: "EHOSTUNREACH", ms: 2 };

const check = (
  answers: Readonly<Record<string, Try>>,
  more: Partial<Parameters<typeof blocksLocalNetwork>[0]> = {},
) => {
  const tried: Array<string> = [];
  return blocksLocalNetwork({
    platform: "darwin",
    release: "25.0.0",
    interfaces: wifi("192.168.1.20"),
    addresses: ["192.168.1.5:37730"],
    attempt: (address) =>
      Effect.sync(() => {
        tried.push(address);
        return answers[address] ?? refusedAtOnce;
      }),
    ...more,
  }).pipe(Effect.map((blocked) => ({ blocked, tried })));
};

it.effect("takes it for macOS when every local address fails at once", () =>
  Effect.gen(function* () {
    expect(yield* check({})).toEqual({ blocked: true, tried: ["192.168.1.5", "192.168.1.1"] });
  }),
);

it.effect("does not take a computer that is off for a permission", () =>
  Effect.gen(function* () {
    const off = (code: string, ms: number) => check({ "192.168.1.5": { code, ms } });
    expect((yield* off("EHOSTDOWN", 1)).blocked).toBe(false);
    expect((yield* off("ETIMEDOUT", 1)).blocked).toBe(false);
    expect((yield* off("EHOSTUNREACH", 900)).blocked).toBe(false);
    // Another device on the same network can be reached.
    for (const code of [null, "ECONNREFUSED", "ETIMEDOUT"]) {
      expect((yield* check({ "192.168.1.1": { code, ms: 3 } })).blocked).toBe(false);
    }
  }),
);

it.effect("asks nobody where the permission does not apply", () =>
  Effect.gen(function* () {
    const none = { blocked: false, tried: [] };
    expect(yield* check({}, { platform: "linux" })).toEqual(none);
    // macOS 14 has no such permission.
    expect(yield* check({}, { release: "23.6.0" })).toEqual(none);
    expect(yield* check({}, { addresses: ["100.64.0.2:37730", "10.0.0.4:37730"] })).toEqual(none);
    expect(yield* check({}, { interfaces: { utun4: wifi("192.168.1.20").en0 } })).toEqual(none);
  }),
);
