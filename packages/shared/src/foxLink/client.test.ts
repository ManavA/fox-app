import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  RelayLine,
  openToPeer,
  type ByteStream,
  type LinkPlatform,
  type LinkSocket,
} from "./client.ts";
import { LINK_CLOSE } from "./protocol.ts";
import { Streams } from "./streams.ts";

const now = () => vi.getMockedSystemTime()!.getTime();
const after = (milliseconds: number, run: () => void) => {
  // oxlint-disable-next-line effecttsgo/global-timers -- The test's fake timers.
  const timer = setTimeout(run, milliseconds);
  return () => clearTimeout(timer);
};
const NOW = Date.UTC(2027, 0, 5, 12);
const HOUR = 3_600_000;

/** Two ends of a connection whose messages arrive a little later, in order. */
const connected = () => {
  const phoneGot: Array<ByteStream> = [];
  const wire = { open: true, clockSetBack: 0, timers: 0 };
  const clock = {
    now: () => now() - wire.clockSetBack,
    after: (milliseconds: number, run: () => void) => {
      wire.timers++;
      return after(milliseconds, run);
    },
  };
  const send = (to: () => Streams) => (frame: Uint8Array) => {
    const copy = frame.slice();
    after(1, () => wire.open && to().receive(copy));
  };
  const computer: Streams = new Streams({
    side: 0,
    start: 4,
    clock,
    onStream: undefined,
    send: send(() => phone),
  });
  const phone: Streams = new Streams({
    side: 1,
    start: 8,
    clock,
    onStream: (stream) => void phoneGot.push(stream),
    send: send(() => computer),
  });
  return { computer, phone, phoneGot, wire };
};

const countOf = async (stream: ByteStream) => {
  let count = 0;
  for await (const chunk of stream.readable) count += chunk.length;
  return count;
};

/** A relay of which the test plays the other end. */
const fakeRelay = async (clock: { readonly behind?: number } = {}) => {
  const sockets: Array<LinkSocket & { readonly sent: Array<unknown> }> = [];
  const platform: LinkPlatform = {
    socket: () => {
      const sent: Array<unknown> = [];
      const socket: (typeof sockets)[number] = {
        sent,
        binaryType: "",
        onopen: null,
        onmessage: null,
        onclose: null,
        onerror: null,
        send: (data) => void sent.push(data),
        close: () => undefined,
      };
      sockets.push(socket);
      return socket;
    },
    post: () => Promise.reject(new Error("unused")),
    now: () => now() - (clock.behind ?? 0),
    after,
    random: (length) => new Uint8Array(length),
  };
  const line = new RelayLine({
    relay: "https://relay.example",
    identity: { publicKey: new Uint8Array(65), sign: async () => new Uint8Array(64) },
    room: { peer: "peer", salt: "salt" },
    platform,
  });
  await vi.advanceTimersByTimeAsync(0);
  const say = (data: string) => sockets.at(-1)!.onmessage!({ data } as never);
  const drop = () => sockets.at(-1)!.onclose!({ code: 1006, reason: "" } as never);
  return { line, sockets, say, drop, platform };
};

const useClock = () => vi.useFakeTimers({ now: NOW });
afterEach(() => void vi.useRealTimers());

describe("Streams", () => {
  it("sends everything before the end, also while it is slowed down", async () => {
    useClock();
    const messages = 160;
    const send = async (pause: number) => {
      const { computer, phoneGot } = connected();
      const writer = computer.open().writable.getWriter();
      await vi.advanceTimersByTimeAsync(5);
      const received = countOf(phoneGot[0]!);
      void (async () => {
        for (let sent = 0; sent < messages; sent++) await writer.write(new Uint8Array(128 * 1024));
        // The last bytes are on their way by then, or still wait for their turn.
        await new Promise<void>((resolve) => void after(pause, resolve));
        await writer.close();
      })();
      await vi.advanceTimersByTimeAsync(10_000);
      return received;
    };
    for (const pause of [10, 30, 50, 60, 70, 80]) {
      expect(await send(pause)).toBe(messages * 128 * 1024);
    }
  });

  it.each(["close", "lost"] as const)(
    "lets a slow reader finish what ended before the %s",
    async (how) => {
      useClock();
      const { computer, phone, phoneGot } = connected();
      const stream = computer.open();
      await vi.advanceTimersByTimeAsync(5);
      const other = phoneGot[0]!;
      const writer = other.writable.getWriter();
      for (let sent = 0; sent < 4; sent++) await writer.write(new Uint8Array(75 * 1024));
      const closing = writer.close();
      await vi.advanceTimersByTimeAsync(50);
      await closing;
      if (how === "close") other.close();
      else {
        phone.failAll("lost");
        computer.failAll("lost");
      }
      await vi.advanceTimersByTimeAsync(50);
      await expect(stream.writable.getWriter().closed).rejects.toThrow();
      expect(await countOf(stream)).toBe(300 * 1024);
    },
  );

  it("counts a stream until what came in it is read or thrown away", async () => {
    useClock();
    const { computer, phoneGot } = connected();
    for (let count = 0; count < 40; count++) {
      const stream = computer.open();
      const writer = stream.writable.getWriter();
      await writer.write(new Uint8Array(1_000));
      await writer.close();
      stream.close();
      await vi.advanceTimersByTimeAsync(10);
    }
    expect(phoneGot).toHaveLength(32);
    expect(await countOf(phoneGot[0]!)).toBe(1_000);
    phoneGot[1]!.close();
    for (let count = 0; count < 3; count++) computer.open();
    await vi.advanceTimersByTimeAsync(10);
    expect(phoneGot).toHaveLength(34);
  });

  it("does not take a reset before the end for an end", async () => {
    useClock();
    const { computer, phoneGot } = connected();
    const stream = computer.open();
    await vi.advanceTimersByTimeAsync(5);
    void phoneGot[0]!.writable.getWriter().write(new Uint8Array(1_000));
    await vi.advanceTimersByTimeAsync(50);
    phoneGot[0]!.close();
    await vi.advanceTimersByTimeAsync(50);
    await expect(countOf(stream)).rejects.toThrow("closed the stream");
  });

  it("stays calm when the clock is set back, and still notices a sleeping device", async () => {
    useClock();
    const { computer, wire } = connected();
    const stream = computer.open();
    let failed = false;
    stream.readable
      .getReader()
      .read()
      .catch(() => (failed = true));
    await vi.advanceTimersByTimeAsync(5);
    wire.clockSetBack = 30 * 24 * HOUR;
    wire.timers = 0;
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(wire.timers).toBeLessThan(100);
    expect(failed).toBe(false);
    wire.open = false;
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(failed).toBe(true);
  });

  it("gives an error when the other device falls asleep, and not when it is only quiet", async () => {
    useClock();
    const { computer, wire } = connected();
    const stream = computer.open();
    let failed = false;
    stream.readable
      .getReader()
      .read()
      .catch(() => (failed = true));
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(failed).toBe(false);
    wire.open = false;
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(failed).toBe(true);
  });
});

describe("RelayLine", () => {
  it.each([
    "not json",
    "null",
    "[]",
    '{"peer":"yes"}',
    '{"close":"x"}',
    '{"close":4429}',
    '{"close":4408,"reason":"x","now":1e999}',
    '{"close":4408,"reason":"x","now":-1}',
    '{"close":4429,"reason":"Infinity","now":1799150400000}',
    '{"close":4429,"reason":"soon","now":1799150400000}',
    '{"close":1e999,"reason":"","now":1799150400000}',
  ])("drops a relay that says %s, and tries again", async (nonsense) => {
    useClock();
    const { line, sockets, say } = await fakeRelay();
    expect(() => say(nonsense)).not.toThrow();
    expect(line.state).toEqual({ at: "connecting" });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(sockets).toHaveLength(2);
    line.stop();
  });

  it("waits a day at most, however far away the time it is told", async () => {
    useClock();
    const { line, sockets, say } = await fakeRelay();
    say(
      JSON.stringify({ close: LINK_CLOSE.limit, reason: String(NOW + 40 * 24 * HOUR), now: NOW }),
    );
    await vi.advanceTimersByTimeAsync(23 * HOUR);
    expect(sockets).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2 * HOUR);
    expect(sockets.length).toBeGreaterThan(1);
    line.stop();
  });

  it("counts a wait by the relay's clock when its own is wrong", async () => {
    useClock();
    const { line, sockets, say } = await fakeRelay({ behind: 30 * 24 * HOUR });
    say(JSON.stringify({ close: LINK_CLOSE.limit, reason: String(NOW + HOUR), now: NOW }));
    await vi.advanceTimersByTimeAsync(HOUR - 60_000);
    expect(sockets).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(sockets.length).toBeGreaterThan(1);
    line.stop();
  });

  it("comes back ever more slowly while its connections do not last", async () => {
    useClock();
    const { line, sockets, say, drop } = await fakeRelay();
    for (let seen = 0, second = 0; second < 24 * 3_600; second++) {
      if (sockets.length > seen) {
        seen = sockets.length;
        say('{"peer":false}');
        after(20_000, drop);
      }
      await vi.advanceTimersByTimeAsync(1_000);
    }
    expect(sockets.length).toBeLessThan(600);
    line.stop();
  });

  it("is back soon after a time without network, and at once when it is told", async () => {
    useClock();
    const { line, sockets, say, drop } = await fakeRelay();
    const offline = async (minutes: number) => {
      const end = now() + minutes * 60_000;
      while (now() < end) {
        if (sockets.at(-1)!.onclose !== null) drop();
        await vi.advanceTimersByTimeAsync(1_000);
      }
    };
    say('{"peer":true}');
    await offline(60);
    const before = sockets.length;
    await vi.advanceTimersByTimeAsync(90_000);
    expect(sockets.length).toBeGreaterThan(before);

    await offline(60);
    const last = sockets.length;
    line.retryNow();
    line.retryNow();
    await vi.advanceTimersByTimeAsync(0);
    expect(sockets).toHaveLength(last + 1);
    say('{"peer":true}');
    expect(line.state).toEqual({ at: "ready" });
    line.stop();
  });

  it("asks a connection that may be dead when it is told that the network is back", async () => {
    useClock();
    const { line, sockets, say } = await fakeRelay();
    say('{"peer":true}');
    line.retryNow();
    expect(sockets[0]!.sent).toEqual(["ping"]);
    say("pong");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sockets).toHaveLength(1);
    line.retryNow();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sockets).toHaveLength(2);
    line.stop();
  });

  it("dials or asks at most every five seconds, however often it is told to", async () => {
    useClock();
    const { line, sockets, say, drop } = await fakeRelay();
    const spam = async (seconds: number, each: () => void) => {
      for (let step = 0; step < seconds * 100; step++) {
        line.retryNow();
        each();
        await vi.advanceTimersByTimeAsync(10);
      }
    };
    await spam(30, () => sockets.at(-1)!.onclose !== null && drop());
    expect(sockets.length).toBeGreaterThan(4);
    expect(sockets.length).toBeLessThan(9);
    const socket = sockets.at(-1)!;
    if (socket.onclose === null) await vi.advanceTimersByTimeAsync(5_000);
    say('{"peer":true}');
    const { sent } = sockets.at(-1)!;
    await spam(30, () => sent.length > 0 && say("pong"));
    expect(sent.length).toBeGreaterThan(4);
    expect(sent.length).toBeLessThan(8);
    line.stop();
  });

  it("lets tries that are asked for grow apart while the connections do not last", async () => {
    useClock();
    const { line, sockets, say, drop } = await fakeRelay();
    const dialed: Array<number> = [];
    for (let second = 0; second < 600; second++) {
      if (sockets.length > dialed.length) {
        dialed.push(second);
        say('{"peer":false}');
        drop();
      }
      line.retryNow();
      await vi.advanceTimersByTimeAsync(1_000);
    }
    expect(dialed.length).toBeLessThan(20);
    expect(dialed.at(-1)! - dialed.at(-2)!).toBeLessThanOrEqual(61);
    line.stop();
  });

  it("gives a line that is busy with an upload time to answer", async () => {
    useClock();
    const { line, sockets, say } = await fakeRelay();
    say('{"peer":true}');
    const socket = sockets[0]!;
    const opened = line.open();
    await vi.advanceTimersByTimeAsync(0);
    const accept = (socket.sent.at(-1) as Uint8Array).slice(0, 5);
    accept[0] = 2;
    socket.onmessage!({ data: accept.buffer } as never);
    void (await opened).writable.getWriter().write(new Uint8Array(400 * 1024));
    await vi.advanceTimersByTimeAsync(100);
    line.retryNow();
    await vi.advanceTimersByTimeAsync(15_000);
    say("pong");
    expect(line.state).toEqual({ at: "ready" });

    let waiting = 4_000_000;
    Object.defineProperty(socket, "bufferedAmount", { get: () => waiting });
    line.retryNow();
    for (let second = 0; second < 90; second++) {
      waiting -= 40_000;
      await vi.advanceTimersByTimeAsync(1_000);
    }
    expect(sockets).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(45_000);
    expect(sockets).toHaveLength(2);
    line.stop();
  });

  it("keeps to a wait the relay asked for, also when it is told to retry", async () => {
    useClock();
    const { line, sockets, say } = await fakeRelay();
    say(JSON.stringify({ close: LINK_CLOSE.limit, reason: String(NOW + HOUR), now: NOW }));
    line.retryNow();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sockets).toHaveLength(1);
    line.stop();
  });

  it("keeps its pace when the other device reconnects", async () => {
    useClock();
    const { line, sockets, say } = await fakeRelay();
    const socket = sockets[0]!;
    const bytes = () =>
      socket.sent.reduce<number>(
        (sum, item) => sum + (item instanceof Uint8Array ? item.length : 0),
        0,
      );
    for (let round = 0; round < 5; round++) {
      say('{"peer":true}');
      const streams: Array<ByteStream> = [];
      for (let count = 0; count < 30; count++) {
        const opened = line.open();
        await vi.advanceTimersByTimeAsync(0);
        const accept = (socket.sent.at(-1) as Uint8Array).slice(0, 5);
        accept[0] = 2;
        socket.onmessage!({ data: accept.buffer } as never);
        streams.push(await opened);
      }
      for (const stream of streams) {
        void stream.writable
          .getWriter()
          .write(new Uint8Array(512 * 1024))
          .catch(() => undefined);
      }
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(bytes()).toBeGreaterThan(8 * 1024 * 1024);
    expect(bytes()).toBeLessThan(16 * 1024 * 1024);
    line.stop();
  });
});

describe("openToPeer", () => {
  it("gives up on a device that takes the stream and then says nothing", async () => {
    useClock();
    const { computer } = connected();
    const { platform } = await fakeRelay();
    const outcome = openToPeer({
      direct: [],
      relay: { open: async () => computer.open() } as unknown as RelayLine,
      secure: () => new Promise<never>(() => undefined),
      directWithinMs: 1_000,
      platform,
    }).then(
      () => "secured",
      () => "failed",
    );
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await Promise.race([outcome, Promise.resolve("hanging")])).toBe("failed");
  });
});
