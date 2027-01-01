import { LINK_CLOSE, linkMarkAnswer } from "@t3tools/shared/foxLink/protocol";
import { describe, expect, it } from "vite-plus/test";

import { makeRelay, type FakeSocket } from "../../testkit/room.ts";
import { networkOf, siteOf } from "./address.ts";
import type { AlertSender } from "./apns.ts";
import { DAILY_LIMITS, PORTION, REGISTERED_RATE, nextDayAt, type DailyLimits } from "./limits.ts";

const COMPUTER = { peer: "phone", salt: "salt" };
const PHONE = { peer: "computer", salt: "salt" };
const bytes = (size: number) => new Uint8Array(size).fill(7).buffer;
const DAY_MS = 86_400_000;

const limits = (scope: keyof DailyLimits, change: Partial<DailyLimits["all"]>): DailyLimits => ({
  ...DAILY_LIMITS,
  [scope]: { ...DAILY_LIMITS[scope], ...change },
});
type Relay = ReturnType<typeof makeRelay>;

/** What the budget has counted today, once everything on its way has arrived. */
const counted = async (relay: Relay, subject: string) => {
  await relay.spend({ ...NOBODY, used: true });
  const [row] = relay.days.run<DailyLimits["all"]>(
    "SELECT * FROM spent WHERE subject = ? ORDER BY day DESC",
    subject,
  );
  return row;
};
const NOBODY = { room: "", key: "", network: "", invite: null, code: false, known: true };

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

  it("keeps a registered device through a long chat and midnight, and stops a flood", async () => {
    const relay = makeRelay();
    const place = relay.makeRoom();
    const registration = { expiresAt: Date.UTC(2027, 1, 4) };
    const open = async () =>
      (await place.open({
        ...relay.caller("computer", COMPUTER),
        registration,
      })) as FakeSocket;
    const chatting = await open();
    const phone = (await place.open(relay.caller("phone", PHONE))) as FakeSocket;
    relay.clock.now = Date.UTC(2027, 0, 5, 23);
    for (let sent = 0; sent < 3 * 3_600; sent++) {
      relay.clock.now += 1_000;
      place.room.message(chatting, bytes(300));
      if (sent % PORTION.messages === 0) await counted(relay, "all");
    }
    expect(relay.clock.now).toBeGreaterThan(Date.UTC(2027, 0, 6));
    expect(chatting.closed).toBeNull();
    expect(phone.closed).toBeNull();

    for (let sent = 0; sent < 2_000; sent++) place.room.message(chatting, bytes(1));
    expect(chatting.closed?.code).toBe(LINK_CLOSE.limit);

    const late = await open();
    relay.clock.now = registration.expiresAt;
    place.room.message(late, bytes(1));
    expect(late.closed?.code).toBe(LINK_CLOSE.refused);
  });

  it("tells a registered device its pace and stops its key at the day's share", async () => {
    const relay = makeRelay({ limits: limits("registered", { messages: PORTION.messages }) });
    const place = relay.makeRoom();
    const registration = { expiresAt: Date.UTC(2027, 1, 4) };
    const caller = () => ({ ...relay.caller("computer", COMPUTER), registration });
    const computer = (await place.open(caller())) as FakeSocket;
    expect(JSON.parse(computer.got[0] as string)).toMatchObject({ rate: REGISTERED_RATE });
    await place.open(relay.caller("phone", PHONE));
    for (let sent = 0; sent < PORTION.messages; sent++) place.room.message(computer, bytes(1));
    expect((await computer.ended).code).toBe(LINK_CLOSE.limit);
    expect(await place.open(caller())).toMatchObject({ reason: "limit", what: "messages" });
  });

  describe("a browser without an invite", () => {
    const guest = (relay: Relay, room = PHONE as never) => ({
      ...relay.caller("phone", room),
      guest: true as const,
    });
    const host = (relay: Relay, room = COMPUTER as never) => ({
      ...relay.caller("computer", room),
      invite: "laptop",
      vouch: true as const,
    });

    it.each([
      ["a pair", COMPUTER, PHONE],
      ["a code", { code: "code" }, { code: "code" }],
    ])("comes in where the computer vouches for it, in the room of %s", async (_, own, theirs) => {
      const relay = makeRelay();
      const place = relay.makeRoom();
      expect(await place.open(guest(relay, theirs as never))).toEqual({ reason: "refused" });
      const computer = (await place.open(host(relay, own as never))) as FakeSocket;
      const phone = (await place.open(guest(relay, theirs as never))) as FakeSocket;
      place.room.message(phone, bytes(3));
      expect((computer.got.at(-1) as ArrayBuffer).byteLength).toBe(3);
      expect(await counted(relay, "invite:laptop")).toMatchObject({ connections: 2 });
    });

    it("stays out where the computer only pairs", async () => {
      const relay = makeRelay();
      const place = relay.makeRoom();
      await place.open({ ...host(relay), vouch: undefined } as never);
      expect(await place.open(guest(relay))).toEqual({ reason: "refused" });
    });

    it("goes when the computer's own access goes, and stays away", async () => {
      const relay = makeRelay();
      const place = relay.makeRoom();
      await place.open(host(relay));
      const phone = (await place.open(guest(relay))) as FakeSocket;
      relay.service.revoked = "laptop";
      place.room.message(phone, bytes(1));
      expect(phone.closed?.code).toBe(LINK_CLOSE.refused);
      expect(await place.open(guest(relay))).toEqual({ reason: "refused" });
    });

    it("spends from the day of the computer that vouched for it", async () => {
      const relay = makeRelay({ limits: limits("registered", { messages: PORTION.messages * 2 }) });
      const registration = { expiresAt: relay.clock.now + DAY_MS };
      const chat = async (phone: string) => {
        const place = relay.makeRoom();
        const own = { ...host(relay), invite: null, registration, roomId: phone };
        const computer = await place.open(own);
        if ("reason" in computer) return computer;
        const opened = await place.open({ ...guest(relay), key: phone, roomId: phone });
        if ("reason" in opened) return opened;
        for (let sent = 0; sent < PORTION.messages; sent++) place.room.message(opened, bytes(1));
        return opened;
      };
      expect(await chat("one")).toHaveProperty("got");
      expect(await counted(relay, "key:computer")).toMatchObject({ messages: PORTION.messages });
      expect(await chat("two")).toHaveProperty("got");
      expect(await counted(relay, "key:two")).toMatchObject({ messages: PORTION.messages });
      expect(await chat("three")).toMatchObject({ reason: "limit", what: "messages" });
    });

    it.each(["a message", "a new connection"])(
      "lets the computer notice the end of its lease at %s of the browser",
      async (how) => {
        const relay = makeRelay();
        const place = relay.makeRoom();
        const expiresAt = relay.clock.now + 60_000;
        const own = () => ({ ...host(relay), invite: null });
        const computer = (await place.open({
          ...own(),
          registration: { expiresAt },
        })) as FakeSocket;
        const phone = (await place.open(guest(relay))) as FakeSocket;
        relay.clock.now = expiresAt;
        if (how === "a message") place.room.message(phone, bytes(1));
        else expect(await place.open(guest(relay))).toEqual({ reason: "refused" });
        expect(computer.closed?.code).toBe(LINK_CLOSE.refused);
        await place.open({ ...own(), registration: { expiresAt: expiresAt + DAY_MS } });
        expect(await place.open(guest(relay))).toHaveProperty("got");
      },
    );

    it("comes in by one room for all codes of a day, each in place of the one before", async () => {
      const relay = makeRelay();
      const place = relay.makeRoom();
      const door = { code: "door" } as never;
      const computer = (await place.open(host(relay, door))) as FakeSocket;
      const first = (await place.open(guest(relay, door))) as FakeSocket;
      relay.clock.now += 60 * 60_000;
      const second = (await place.open({ ...guest(relay, door), key: "tablet" })) as FakeSocket;
      expect(first.closed?.code).toBe(LINK_CLOSE.replaced);
      place.room.message(second, bytes(3));
      expect((computer.got.at(-1) as ArrayBuffer).byteLength).toBe(3);
      expect(computer.closed).toBeNull();
      expect(await counted(relay, "key:computer")).toMatchObject({ rooms: 1 });
      relay.clock.now += DAY_MS;
      expect(await place.open(guest(relay, door))).toEqual({ reason: "ended" });
    });

    it("has no longer than a registered computer", async () => {
      const relay = makeRelay();
      const place = relay.makeRoom();
      const expiresAt = relay.clock.now + 60_000;
      await place.open({ ...host(relay), invite: null, registration: { expiresAt } });
      const phone = (await place.open(guest(relay))) as FakeSocket;
      expect(phone.seat.registration).toEqual({ expiresAt });
      relay.clock.now = expiresAt;
      expect(await place.open(guest(relay))).toEqual({ reason: "refused" });
    });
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

  it("ends a connection that does not read, whatever else it says, and keeps one that does", async () => {
    const { relay, place, computer, phone } = await connected();
    const send = () => {
      relay.clock.now += 1_000;
      place.room.message(computer, bytes(128 * 1024));
    };
    const answerMark = () => {
      const last = phone.got.findLast((data) => typeof data === "string" && data.includes("mark"));
      const { mark } = JSON.parse(last as string) as { mark: string };
      place.room.message(phone, linkMarkAnswer(mark));
    };
    for (let sent = 1; sent <= 640; sent++) {
      send();
      if (sent % 32 === 0) answerMark();
      if (sent === 320) place.sleep();
    }
    expect(phone.closed).toBeNull();
    for (let sent = 0; sent < 200 && phone.closed === null; sent++) {
      send();
      place.room.message(phone, "ping");
    }
    expect(phone.closed?.code).toBe(LINK_CLOSE.limit);
    expect(computer.closed).toBeNull();
  });

  it("does not forget what an old connection has not read when a new one replaces it", async () => {
    const { relay, place, computer, phone } = await connected();
    const again = async () => (await place.open(relay.caller("phone", PHONE))) as FakeSocket;
    const fill = (mebibytes: number) => {
      for (let sent = 0; sent < mebibytes * 8; sent++) {
        relay.clock.now += 20;
        place.room.message(computer, bytes(128 * 1024));
      }
    };
    fill(20);
    const second = await again();
    fill(20);
    expect(second.closed).toBeNull();
    place.sleep();
    const third = await again();
    fill(20);
    expect(third.closed?.code).toBe(LINK_CLOSE.limit);

    for (const gone of [phone, second, third]) gone.vanish();
    const honest = await again();
    fill(20);
    expect(honest.closed).toBeNull();
  });

  it("keeps a device that reads everything, though its old connections never close", async () => {
    const { relay, place, computer } = await connected();
    for (let change = 0; change < 40; change++) {
      const phone = (await place.open(relay.caller("phone", PHONE))) as FakeSocket;
      for (let sent = 0; sent < 30; sent++) {
        place.room.message(computer, bytes(128 * 1024));
        const last = phone.got.at(-1);
        if (typeof last !== "string") continue;
        place.room.message(phone, linkMarkAnswer((JSON.parse(last) as { mark: string }).mark));
      }
      relay.clock.now += 5_000;
      if (change % 10 === 0) place.sleep();
      expect(phone.closed).toBeNull();
    }
    expect(place.restarts).toBe(0);
  });

  it("forgives replaced connections after a few minutes", async () => {
    const { relay, place, computer } = await connected();
    const reconnect = async () => {
      const phone = (await place.open(relay.caller("phone", PHONE))) as FakeSocket;
      for (let sent = 0; sent < 160 && phone.closed === null; sent++) {
        relay.clock.now += 20;
        place.room.message(computer, bytes(128 * 1024));
      }
      return phone.closed;
    };
    await reconnect();
    await reconnect();
    expect(await reconnect()).toMatchObject({ code: LINK_CLOSE.limit });
    relay.clock.now += 4 * 60_000;
    expect(await reconnect()).toBeNull();
  });

  it("starts anew before slow reconnects of a device that never reads fill its memory", async () => {
    const { relay, place, computer } = await connected();
    let most = 0;
    for (let round = 0; round < 30 && computer.closed === null; round++) {
      await place.open(relay.caller("phone", PHONE));
      for (let sent = 0; sent < 160; sent++) {
        relay.clock.now += 1_250;
        place.room.message(computer, bytes(128 * 1024));
      }
      most = Math.max(most, place.held());
    }
    expect(place.restarts).toBe(1);
    expect(most).toBeLessThan(100 * 1024 * 1024);
  });

  it("does not take an invented sign of reading", async () => {
    const { place, phone } = await connected();
    place.room.message(phone, linkMarkAnswer("guess"));
    expect(phone.closed?.code).toBe(LINK_CLOSE.bad);
  });

  it("stops everything at the day's total until the next day", async () => {
    const relay = makeRelay({ limits: limits("all", { messages: PORTION.messages * 2 }) });
    const { place, computer } = await connected(relay);
    for (let sent = 0; sent < PORTION.messages; sent++) place.room.message(computer, bytes(1));
    await counted(relay, "all");
    relay.clock.now += 5_000;
    for (let sent = 0; sent < PORTION.messages; sent++) place.room.message(computer, bytes(1));
    const tomorrow = nextDayAt(relay.clock.now);
    expect(await computer.ended).toEqual({ code: LINK_CLOSE.limit, reason: String(tomorrow) });
    expect(await place.open(relay.caller("computer", COMPUTER))).toMatchObject({
      reason: "limit",
      what: "messages",
    });
    relay.clock.now = tomorrow;
    relay.forget();
    expect(await place.open(relay.caller("computer", COMPUTER))).toHaveProperty("got");
  });

  it("counts what was used and nothing else, also over sleep, midnight and reconnects", async () => {
    const relay = makeRelay();
    const { place, computer } = await connected(relay);
    for (let round = 0; round < 50; round++) {
      const again = (await place.open(relay.caller("phone", PHONE))) as FakeSocket;
      again.close(1000, "");
      place.room.gone(again);
    }
    expect(await counted(relay, "all")).toMatchObject({ connections: 52, messages: 0, bytes: 0 });
    for (let sent = 0; sent < 3; sent++) place.room.message(computer, bytes(100));
    place.sleep();
    relay.clock.now = nextDayAt(relay.clock.now);
    relay.forget();
    place.room.message(computer, bytes(100));
    computer.close(1000, "");
    place.room.gone(computer);
    place.room.gone(computer);
    await expect
      .poll(() => counted(relay, "room:room"))
      .toMatchObject({ connections: 0, messages: 4, bytes: 400 });
  });

  it("counts a line once when it comes back within ten minutes, but not without end", async () => {
    const relay = makeRelay();
    const place = relay.makeRoom();
    const caller = () => ({
      ...relay.caller("computer", COMPUTER),
      registration: { expiresAt: relay.clock.now + DAY_MS },
    });
    const drop = async (minutes: number) => {
      const line = (await place.open(caller())) as FakeSocket;
      // It was up for long before it was lost.
      relay.clock.now += 60 * 60_000;
      line.close(1006, "");
      place.room.gone(line);
      relay.clock.now += minutes * 60_000;
    };
    await drop(1);
    await drop(1);
    await drop(11);
    await drop(1);
    expect(await counted(relay, "key:computer")).toMatchObject({ connections: 2 });
    expect(await counted(relay, "all")).toMatchObject({ connections: 4 });
    let last: unknown;
    let dials = 4;
    do {
      last = await place.open(caller());
      dials++;
    } while (!("reason" in (last as object)));
    expect(last).toMatchObject({ reason: "limit", what: "connections" });
    expect(dials).toBe(1_001);
  });

  it("lets a code's room take next to nothing of the day", async () => {
    const relay = makeRelay();
    const place = relay.makeRoom();
    let last: unknown;
    let connects = 0;
    do {
      last = await place.open(relay.caller("guest", { code: "code" }));
      connects++;
    } while (!("reason" in (last as object)));
    expect(connects).toBe(101);
    expect(last).toMatchObject({ what: "connections" });
    expect(await counted(relay, "all")).toMatchObject({ connections: 100, messages: 0 });
  });

  it("keeps connecting a pair it knows when newcomers have used up their part", async () => {
    const relay = makeRelay({ limits: limits("all", { connections: 10, rooms: 5 }) });
    const { place } = await connected(relay);
    relay.clock.now = nextDayAt(relay.clock.now);
    const newcomer = async (name: string) =>
      relay.makeRoom().open({ ...relay.caller(name, COMPUTER), roomId: name });
    for (const name of ["a", "b", "c", "d", "e"])
      expect(await newcomer(name)).toHaveProperty("got");
    expect(await newcomer("f")).toEqual({
      reason: "limit",
      what: "rooms",
      until: nextDayAt(relay.clock.now),
    });
    for (let round = 0; round < 5; round++) {
      expect(await place.open(relay.caller("phone", PHONE))).toHaveProperty("got");
    }
    expect(await place.open(relay.caller("phone", PHONE))).toMatchObject({
      what: "connections",
      everybody: true,
    });
  });

  it("stops one invite without the others, and ends its connections once it is taken back", async () => {
    const relay = makeRelay({ limits: limits("invite", { connections: 2 }) });
    const open = async (name: string, invite: string) => {
      const place = relay.makeRoom();
      const caller = { ...relay.caller(name, COMPUTER), roomId: name, invite };
      return { place, socket: (await place.open(caller)) as FakeSocket };
    };
    const first = await open("a", "ANNA");
    await open("b", "ANNA");
    expect((await open("c", "ANNA")).socket).toMatchObject({ reason: "limit" });
    const other = await open("d", "BEN");
    relay.service.revoked = "ANNA";
    first.place.room.message(first.socket, "ping");
    other.place.room.message(other.socket, "ping");
    expect(first.socket.closed?.code).toBe(LINK_CLOSE.refused);
    expect(other.socket.got.at(-1)).toBe("pong");
  });

  it("passes nothing on to a lost phone that only listens", async () => {
    const relay = makeRelay();
    const place = relay.makeRoom();
    const lost = { ...relay.caller("phone", PHONE), invite: "PHONE" };
    const computer = (await place.open(relay.caller("computer", COMPUTER))) as FakeSocket;
    const phone = (await place.open(lost)) as FakeSocket;
    relay.service.revoked = "PHONE";
    place.room.message(computer, bytes(10));
    expect(phone.got.filter((data) => typeof data !== "string")).toEqual([]);
    expect(phone.closed?.code).toBe(LINK_CLOSE.refused);
    expect(computer.got.at(-1)).toBe('{"peer":false}');
  });

  it("writes nothing for a new room the day has no place for", async () => {
    const relay = makeRelay({ limits: limits("address", { rooms: 1 }) });
    await relay.makeRoom().open({ ...relay.caller("a", COMPUTER), roomId: "first" });
    const second = relay.makeRoom();
    const caller = () => ({ ...relay.caller("b", COMPUTER), roomId: "second" });
    expect(await second.open(caller())).toMatchObject({ reason: "limit", what: "rooms" });
    expect(second.store.run("SELECT * FROM sqlite_master")).toEqual([]);
    expect(await second.open(caller(), "203.0.113.8")).toHaveProperty("got");
  });

  it("records the end of a room it never saw, but not without limit", async () => {
    const relay = makeRelay({ limits: limits("address", { ends: 1 }) });
    const place = relay.makeRoom();
    const end = relay.caller("computer", COMPUTER, "end");
    expect(await place.room.act(end, "", null)).toEqual({ status: 200, body: {} });
    expect(await place.open(relay.caller("phone", PHONE))).toEqual({ reason: "ended" });
    relay.clock.now = place.wake.at!;
    const other = relay.makeRoom();
    await other.room.act({ ...end, roomId: "b" }, "", null);
    const third = relay.makeRoom();
    expect(await third.room.act({ ...end, roomId: "c" }, "", null)).toMatchObject({
      what: "ends",
    });
    expect(third.store.run("SELECT * FROM sqlite_master")).toEqual([]);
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

  it("does not let a connection wait for Apple", async () => {
    const apple: Array<() => void> = [];
    const relay = makeRelay({
      alerts: () =>
        new Promise((resolve) => apple.push(() => resolve({ reason: null, gone: false }))),
    });
    const place = relay.makeRoom();
    const phone = { token: "ab".repeat(32), environment: "production" };
    await place.room.act(relay.caller("phone", PHONE, "alerts-on"), "", phone);
    const alert = place.room.act(relay.caller("computer", COMPUTER, "alert"), "", { text: "test" });
    expect(await place.open(relay.caller("computer", COMPUTER))).toHaveProperty("got");
    expect(apple).toHaveLength(1);
    apple[0]!();
    expect(await alert).toMatchObject({ status: 200 });
  });
});

describe("Budget", () => {
  it("counts an address under a new hash each day, and forgets the day before", async () => {
    const relay = makeRelay();
    const addresses = () =>
      relay.days.run<{ subject: string }>(
        "SELECT subject FROM spent WHERE subject LIKE 'address:%'",
      );
    const place = relay.makeRoom();
    const socket = (await place.open(relay.caller("computer", COMPUTER))) as FakeSocket;
    const [first] = addresses();
    expect(first!.subject).not.toContain("203.0.113");
    relay.clock.now = nextDayAt(relay.clock.now);
    relay.forget();
    expect(relay.days.run("SELECT * FROM salt")).toEqual([]);
    place.room.message(socket, bytes(1));
    socket.close(1000, "");
    place.room.gone(socket);
    await relay.makeRoom().open({ ...relay.caller("other", COMPUTER), roomId: "other" });
    expect(addresses()).toHaveLength(1);
    expect(addresses()[0]).not.toEqual(first);
  });

  it("takes the addresses of one IPv6 customer as one", () => {
    expect(networkOf("2001:db8:1:2::1")).toBe(networkOf("2001:0db8:1:2:ffff::9"));
    expect(networkOf("2001:db8:1:2::1")).not.toBe(networkOf("2001:db8:1:3::1"));
    expect(networkOf("::ffff:203.0.113.7")).toBe("203.0.113.7");
    expect(siteOf(networkOf("2001:db8:1:2::1"))).toBe(siteOf(networkOf("2001:db8:1:ffff::1")));
    expect(siteOf(networkOf("2001:db8:1:2::1"))).not.toBe(siteOf(networkOf("2001:db8:2:2::1")));
    expect(siteOf("203.0.113.7")).toBe("203.0.113.7");
  });

  it("leaves half of the day to others when one IPv6 site changes its networks", async () => {
    const relay = makeRelay();
    const used = DAILY_LIMITS.site.messages / 10;
    const from = (network: string, key: string) => ({ ...NOBODY, network, key, room: key });
    for (let subnet = 0; subnet < 10; subnet++) {
      await relay.spend({
        ...from(networkOf(`2001:db8:1:${subnet}::1`), `${subnet}`),
        messages: used,
        used: true,
      });
    }
    const connections = 1;
    expect(
      await relay.spend({ ...from(networkOf("2001:db8:1:ff::1"), "next"), connections }),
    ).toMatchObject({ ok: false, what: "messages", everybody: false });
    expect(
      await relay.spend({ ...from(networkOf("2001:db8:2:1::1"), "else"), connections }),
    ).toEqual({ ok: true });
  });
});
