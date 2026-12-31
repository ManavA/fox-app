import { expect, it } from "vite-plus/test";
import { memoryStore } from "../../testkit/room.ts";
import { Registration } from "./registration.ts";

it("renews on the next UTC day while paused and refuses yesterday's proof", () => {
  const midnight = Date.UTC(2027, 0, 4);
  const beforeMidnight = midnight - 1;
  const network = "192.0.2.1";
  const first = { key: "first", at: beforeMidnight };
  const second = { key: "second", at: beforeMidnight };
  const limits = { global: 1, network: 1 };
  const registration = new Registration(memoryStore());

  expect(registration.grant(first, network, beforeMidnight, true, limits)).toEqual({
    expiresAt: Date.UTC(2027, 1, 2),
  });
  expect(registration.grant(second, network, beforeMidnight, true, limits)).toEqual({
    reason: "limit",
    until: midnight,
  });
  expect(registration.grant(first, network, midnight, false, limits)).toEqual({
    reason: "clock",
    until: midnight,
  });
  expect(registration.grant({ ...first, at: midnight }, network, midnight, false, limits)).toEqual({
    expiresAt: Date.UTC(2027, 1, 3),
  });
  const expiry = Date.UTC(2027, 1, 3);
  expect(registration.admit(first.key, network, expiry - 1)).toEqual({
    expiresAt: expiry,
    dayEndsAt: expiry,
  });
  expect(registration.admit(first.key, network, expiry)).toEqual({ reason: "refused" });
  expect(registration.grant({ ...first, at: expiry }, network, expiry, false, limits)).toEqual({
    reason: "refused",
  });
});

it("caps registered admissions by key and network until the next UTC day", () => {
  const today = Date.UTC(2027, 0, 4);
  const tomorrow = Date.UTC(2027, 0, 5);
  const network = "192.0.2.1";
  const registration = new Registration(memoryStore());
  const keys = ["a", "b", "c", "d", "e"].map((key) => ({ key, at: today }));
  for (const claim of keys) {
    expect(
      registration.grant(claim, network, today, true, { global: 100, network: 5 }),
    ).toHaveProperty("expiresAt");
  }
  for (const { key } of keys.slice(0, 4)) {
    for (let used = 0; used < 24; used++) {
      expect(registration.admit(key, network, today)).toHaveProperty("expiresAt");
    }
  }
  expect(registration.admit("a", "192.0.2.2", today)).toEqual({ reason: "limit", until: tomorrow });
  for (let used = 0; used < 4; used++) {
    expect(registration.admit("e", network, today)).toHaveProperty("expiresAt");
  }
  expect(registration.admit("e", network, today)).toEqual({ reason: "limit", until: tomorrow });
  expect(registration.admit("e", network, tomorrow)).toHaveProperty("expiresAt");
});
