import { expect, it } from "vite-plus/test";
import { memoryStore } from "../../testkit/room.ts";
import { Registration } from "./registration.ts";

it("renews on the next UTC day while paused and refuses yesterday's proof", () => {
  const midnight = Date.UTC(2027, 0, 4);
  const beforeMidnight = midnight - 1;
  const network = "192.0.2.1";
  const first = { key: "first", at: beforeMidnight };
  const second = { key: "second", at: beforeMidnight };
  const limits = { global: 1, network: 1, site: 1 };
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
      registration.grant(claim, network, today, true, { global: 100, network: 5, site: 10 }),
    ).toHaveProperty("expiresAt");
  }
  for (const { key } of keys.slice(0, 1)) {
    for (let used = 0; used < 600; used++) {
      expect(registration.admit(key, network, today)).toHaveProperty("expiresAt");
    }
  }
  expect(registration.admit("a", "192.0.2.2", today)).toEqual({ reason: "limit", until: tomorrow });
  expect(registration.admit("e", network, today)).toEqual({ reason: "limit", until: tomorrow });
  expect(registration.admit("e", network, tomorrow)).toHaveProperty("expiresAt");
});

it("leaves registration and admission to others when one IPv6 site takes all it can", () => {
  const start = Date.UTC(2027, 0, 4);
  const limits = { global: 100, network: 5, site: 10 };
  const registration = new Registration(memoryStore());
  const flood: Array<string> = [];
  const networkAt = (index: number) => `2001:db8:1:${index.toString(16)}`;
  for (let day = 0; day < 4; day++) {
    const now = start + day * 86_400_000;
    for (let index = 0; index < 300; index++) {
      const key = `flood-${day}-${index}`;
      if ("expiresAt" in registration.grant({ key, at: now }, networkAt(index), now, true, limits))
        flood.push(key);
    }
    const honest = { key: `honest-${day}`, at: now };
    expect(registration.grant(honest, "2001:db8:2:1", now, true, limits)).toHaveProperty(
      "expiresAt",
    );
    for (const [index, key] of flood.entries())
      for (let used = 0; used < 200; used++) registration.admit(key, networkAt(index), now);
    expect(registration.admit("honest-0", "2001:db8:2:1", now)).toHaveProperty("expiresAt");
  }
  expect(flood).toHaveLength(40);
});

it("keeps a part of the day's admissions for devices from the days before", () => {
  const today = Date.UTC(2027, 0, 4);
  const tomorrow = today + 86_400_000;
  const limits = { global: 1_000, network: 5, site: 10 };
  const registration = new Registration(memoryStore());
  registration.grant({ key: "old", at: today }, "192.0.2.1", today, true, limits);
  let refused = false;
  for (let index = 0; index < 40; index++) {
    const key = `new-${index}`;
    const network = `198.51.100.${index}`;
    registration.grant({ key, at: tomorrow }, network, tomorrow, true, limits);
    for (let used = 0; used < 200; used++)
      refused ||= "reason" in registration.admit(key, network, tomorrow);
  }
  expect(refused).toBe(true);
  expect(registration.admit("old", "192.0.2.1", tomorrow)).toHaveProperty("expiresAt");
});

it("renews devices of earlier days when new keys took all grants of the day", () => {
  const start = Date.UTC(2027, 0, 4);
  const later = start + 28 * 86_400_000;
  const limits = { global: 100, network: 5, site: 10 };
  const registration = new Registration(memoryStore());
  const grant = (key: string, network: string, now: number) =>
    registration.grant({ key, at: now }, network, now, true, limits);
  grant("old", "192.0.2.1", start);
  for (let index = 0; index < 100; index++) {
    // Some of them share the network of the old device.
    const network = index < 5 ? "192.0.2.1" : `198.51.100.${Math.floor(index / 5)}`;
    expect(grant(`new-${index}`, network, later)).toHaveProperty("expiresAt");
  }
  expect(grant("one-more", "203.0.113.1", later)).toMatchObject({ reason: "limit" });
  expect(grant("old", "192.0.2.1", later)).toHaveProperty("expiresAt");
});
