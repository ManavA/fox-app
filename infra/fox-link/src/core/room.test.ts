import { LINK_CLOSE } from "@t3tools/shared/foxLink/protocol";
import { describe, expect, it } from "vite-plus/test";

import { makeRelay, type FakeSocket } from "../../testkit/room.ts";
import type { AlertSender } from "./apns.ts";
import { DAILY_LIMITS, LEASE, nextDayAt, type DailyLimits } from "./limits.ts";

const COMPUTER = { peer: "phone", salt: "salt" };
const PHONE = { peer: "computer", salt: "salt" };
const bytes = (size: number) => new Uint8Array(size).fill(7).buffer;
const DAY_MS = 86_400_000;

const limits = (scope: keyof DailyLimits, change: Partial<DailyLimits["all"]>): DailyLimits => ({
  ...DAILY_LIMITS,
  [scope]: { ...DAILY_LIMITS[scope], ...change },
});

const connected = async (relay = makeRelay()) => {
  const place = relay.makeRoom();
  const computer = (await place.open(relay.caller("computer", COMPUTER))) as FakeSocket;
  const phone = (await place.open(relay.caller("phone", PHONE))) as FakeSocket;
  return { relay, place, computer, phone };
};

describe("Room", () => {
  it("passes messages between the two and says when the other one comes and goes", async () => {
    const { place, computer, phone } = await connected();
    expect(computer.got).toEqual(['{"peer":false}', '{"peer":true}']);
    expect(phone.got).toEqual(['{"peer":true}']);
    const message = bytes(3);
    place.room.message(computer, message);
    expect(phone.got.at(-1)).toBe(message);
    phone.close(1000, "");
    place.room.gone(phone);
    expect(computer.got.at(-1)).toBe('{"peer":false}');
  });

  it("takes a used claim no second time, and forgets it once its time has passed", async () => {
    const relay = makeRelay();
    const place = relay.makeRoom();
    const caller = relay.caller("computer", COMPUTER);
    await place.open(caller);
    expect(await place.open(caller)).toEqual({ reason: "refused" });
    relay.clock.now += 6 * 60_000;
    await place.open(relay.caller("computer", COMPUTER));
    expect(place.store.run("SELECT value FROM nonce")).toHaveLength(1);
  });

  it("puts a device's new connection in place of its old one", async () => {
    const { relay, place, computer, phone } = await connected();
    const again = (await place.open(relay.caller("computer", COMPUTER))) as FakeSocket;
    expect(computer.closed?.code).toBe(LINK_CLOSE.replaced);
    expect(phone.got).toEqual(['{"peer":true}', '{"peer":true}']);
    place.room.message(phone, bytes(1));
    expect(again.got).toHaveLength(2);
  });

  it("keeps a pairing code's room for the first two keys and ten minutes", async () => {
    const relay = makeRelay();
    const place = relay.makeRoom();
    const code = { code: "code" };
    const host = (await place.open(relay.caller("host", code))) as FakeSocket;
    await place.open(relay.caller("guest", code));
    expect(await place.open(relay.caller("stranger", code))).toEqual({ reason: "refused" });
    expect(await place.room.act(relay.caller("stranger", code, "end"), "", null)).toEqual({
      reason: "refused",
    });
    relay.clock.now = place.wake.at!;
    expect(await place.open(relay.caller("guest", code))).toEqual({ reason: "ended" });
    await place.room.wake();
    expect(host.closed?.code).toBe(LINK_CLOSE.ended);
    expect(place.store.run("SELECT * FROM sqlite_master")).toEqual([]);
  });

  it("ends for both when one removes the pair, and tells the one that was away", async () => {
    const { relay, place, computer, phone } = await connected();
    await place.room.act(relay.caller("computer", COMPUTER, "end"), "", null);
    expect([computer.closed?.code, phone.closed?.code]).toEqual([
      LINK_CLOSE.ended,
      LINK_CLOSE.ended,
    ]);
    expect(await place.open(relay.caller("phone", PHONE))).toEqual({ reason: "ended" });
    relay.clock.now = place.wake.at!;
    await place.room.wake();
    expect(place.store.run("SELECT * FROM sqlite_master")).toEqual([]);
  });

  it("forgets a room nobody has used for 30 days, but not one in use", async () => {
    const { relay, place, computer, phone } = await connected();
    relay.clock.now += 30 * DAY_MS;
    await place.room.wake();
    expect(computer.closed).toBeNull();
    for (const socket of [computer, phone]) socket.close(1000, "");
    relay.clock.now += 30 * DAY_MS;
    await place.room.wake();
    expect(place.store.run("SELECT * FROM sqlite_master")).toEqual([]);
  });

  it("ends a connection that sends too fast or too much at once", async () => {
    const { place, computer, phone } = await connected();
    for (let sent = 0; sent < 1_001; sent++) place.room.message(computer, bytes(1));
    expect(computer.closed?.code).toBe(LINK_CLOSE.limit);
    expect(phone.got.at(-1)).toBe('{"peer":false}');
    place.room.message(phone, bytes(200_000));
    expect(phone.closed?.code).toBe(LINK_CLOSE.bad);
  });

  it("ends a connection that does not read what it is sent", async () => {
    const { relay, place, computer, phone } = await connected();
    for (let sent = 0; sent < 200 && phone.closed === null; sent++) {
      relay.clock.now += 1_000;
      place.room.message(computer, bytes(128 * 1024));
    }
    expect(phone.closed?.code).toBe(LINK_CLOSE.limit);
    expect(computer.closed).toBeNull();
  });

  it("stops everything at the day's total until the next day", async () => {
    const relay = makeRelay({ limits: limits("all", { messages: LEASE.messages * 2 }) });
    const { place, computer } = await connected(relay);
    for (let sent = 0; sent < LEASE.messages; sent++) place.room.message(computer, bytes(1));
    const closed = await computer.ended;
    const tomorrow = nextDayAt(relay.clock.now);
    expect(closed).toEqual({ code: LINK_CLOSE.limit, reason: String(tomorrow) });
    relay.clock.now = tomorrow;
    expect(await place.open(relay.caller("computer", COMPUTER))).toHaveProperty("got");
  });

  it("does not charge a device again for what its last connection left over", async () => {
    const relay = makeRelay({ limits: limits("room", { messages: LEASE.messages * 2 }) });
    const { place, computer } = await connected(relay);
    computer.close(1000, "");
    place.room.gone(computer);
    expect(await place.open(relay.caller("computer", COMPUTER))).toHaveProperty("got");
  });

  it("writes nothing for a new room the day has no place for", async () => {
    const relay = makeRelay({ limits: limits("address", { rooms: 1 }) });
    await relay.makeRoom().open({ ...relay.caller("a", COMPUTER), roomId: "first" });
    const second = relay.makeRoom();
    const answer = await second.open({ ...relay.caller("b", COMPUTER), roomId: "second" });
    expect(answer).toEqual({ reason: "limit", until: nextDayAt(relay.clock.now) });
    expect(second.store.run("SELECT * FROM sqlite_master")).toEqual([]);
    const other = await second.open(
      { ...relay.caller("b", COMPUTER), roomId: "second" },
      "203.0.113.8",
    );
    expect(other).toHaveProperty("got");
  });

  it("ends open connections at their next message once the service is off", async () => {
    const { relay, place, computer, phone } = await connected();
    relay.service.on = false;
    place.room.message(computer, bytes(1));
    expect([computer.closed?.code, phone.closed?.code]).toEqual([LINK_CLOSE.off, LINK_CLOSE.off]);
    expect(phone.got).toEqual(['{"peer":true}']);
  });

  it("alerts only the phone of the pair, and drops a token Apple calls dead", async () => {
    const sent: Array<unknown> = [];
    let result: Awaited<ReturnType<AlertSender>> = { reason: null, gone: false };
    const relay = makeRelay({
      alerts: async (phone, alert) => {
        sent.push({ phone, alert });
        return result;
      },
    });
    const place = relay.makeRoom();
    const act = (key: string, action: "alert" | "alerts-on" | "end", body: unknown) =>
      place.room.act(
        relay.caller(key, key === "phone" ? PHONE : COMPUTER, action),
        "203.0.113.7",
        body,
      );
    const phone = { token: "ab".repeat(32), environment: "sandbox" };
    expect(await act("computer", "alert", { text: "needs-you" })).toMatchObject({ status: 404 });
    await act("phone", "alerts-on", phone);
    expect(await act("computer", "alert", { text: "My secret project" })).toEqual({
      reason: "bad",
    });
    expect(await act("computer", "alert", { text: "needs-you" })).toMatchObject({ status: 200 });
    expect(sent).toEqual([{ phone, alert: { text: "needs-you" } }]);
    result = { reason: "Unregistered", gone: true };
    expect(await act("computer", "alert", { text: "test" })).toMatchObject({
      status: 502,
      body: { reason: "Unregistered" },
    });
    expect(await act("computer", "alert", { text: "test" })).toMatchObject({ status: 404 });
  });
});

describe("Budget", () => {
  it("tells addresses apart by network, stores none, and forgets the day", async () => {
    const { budget, clock } = makeRelay();
    const spend = async (address: string) => {
      const decision = await budget.spend(
        { room: "r", key: "k", from: { address }, connections: 1 },
        clock.now,
      );
      return decision.ok ? decision.tag : null;
    };
    const tag = await spend("2001:db8:1:2::1");
    expect(await spend("2001:0db8:1:2:ffff::9")).toBe(tag);
    expect(await spend("2001:db8:1:3::1")).not.toBe(tag);
    expect(tag).not.toContain("2001");
    clock.now = nextDayAt(clock.now);
    budget.forgetBefore(clock.now);
    expect(await spend("2001:db8:1:2::1")).not.toBe(tag);
  });
});
