import { describe, expect, it, onTestFinished } from "vite-plus/test";

import { TabWay, type LinkWay, type TabPlatform } from "./browserTabs.ts";
import type { ByteStream } from "./client.ts";
import { toBase64Url } from "./protocol.ts";

const clock = {
  now: () => 0,
  after: (milliseconds: number, run: () => void) => {
    // oxlint-disable-next-line effecttsgo/global-timers -- Real locks and channels need real time.
    const timer = setTimeout(run, milliseconds);
    return () => clearTimeout(timer);
  },
  random: (length: number) => crypto.getRandomValues(new Uint8Array(length)),
};

/** Tabs of one browser, with the runtime's own locks and channels. The other end sends all back. */
const browser = () => {
  const name = toBase64Url(clock.random(12));
  const lines = { live: 0, most: 0, dialed: 0 };
  const echoes = new Set<ByteStream>();
  const makeOwn = (): LinkWay => {
    lines.live++;
    lines.dialed++;
    lines.most = Math.max(lines.most, lines.live);
    let over = false;
    return {
      open: async () => {
        const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
        const closing = new AbortController();
        const stream: ByteStream = {
          readable: readable.pipeThrough(new TransformStream(), { signal: closing.signal }),
          writable,
          close: () => {
            echoes.delete(stream);
            closing.abort();
          },
        };
        echoes.add(stream);
        return stream;
      },
      retryNow: () => undefined,
      stop: () => {
        if (!over) lines.live--;
        over = true;
      },
    };
  };
  const tab = (state = { visible: true, asleep: false }) => {
    const platform: TabPlatform = {
      locks: navigator.locks,
      isVisible: () => state.visible,
      channel: (channelName) => {
        const channel = new BroadcastChannel(channelName);
        const listen = channel.addEventListener.bind(channel) as (
          type: string,
          run: (event: Event) => void,
        ) => void;
        channel.addEventListener = ((type: string, run: (event: Event) => void) =>
          listen(type, (event) => void (state.asleep || run(event)))) as never;
        return channel;
      },
    };
    const way = new TabWay(name, makeOwn, platform, clock);
    onTestFinished(() => way.stop());
    return Object.assign(way, { state });
  };
  return { tab, lines, echoes };
};

const echo = async (way: LinkWay, size: number) => {
  const stream = await way.open();
  const writer = stream.writable.getWriter();
  const sent = Uint8Array.from({ length: size }, (_, at) => (at * 31) % 251);
  void (async () => {
    for (let at = 0; at < size; at += 50_000) await writer.write(sent.subarray(at, at + 50_000));
    await writer.close();
  })().catch(() => undefined);
  const parts: Array<Uint8Array> = [];
  for await (const part of stream.readable) parts.push(part);
  return Buffer.concat(parts).equals(sent);
};

describe("the tabs of one browser", () => {
  it("use one connection, however many ask at once, and hand it on when its tab ends", async () => {
    const { tab, lines } = browser();
    const [first, second, third] = [tab(), tab(), tab()];
    const all = await Promise.all([first, second, third].map((way) => echo(way, 1_000_000)));
    expect(all).toEqual([true, true, true]);
    first.stop();
    expect(await Promise.all([echo(second, 100_000), echo(third, 100_000)])).toEqual([true, true]);
    expect(lines).toEqual({ live: 1, most: 1, dialed: 2 });
  });

  it("break off what went over a tab that ends", async () => {
    const { tab } = browser();
    const [first, second] = [tab(), tab()];
    const stream = await second.open();
    const reading = stream.readable.getReader().read();
    first.stop();
    await expect(reading).rejects.toThrow();
    expect(await echo(second, 10)).toBe(true);
  });

  it("take the connection from a sleeping tab once, and only for somebody who looks", async () => {
    const { tab, lines } = browser();
    const first = tab();
    await echo(first, 10);
    const second = tab({ visible: false, asleep: false });
    first.state.asleep = true;
    await expect(second.open()).rejects.toThrow();
    expect(lines.dialed).toBe(1);
    second.state.visible = true;
    expect(await echo(second, 10)).toBe(true);
    first.state.asleep = false;
    expect(await Promise.all([echo(first, 10), echo(second, 10)])).toEqual([true, true]);
    // The sleeping tab could not let go of its own before.
    expect(lines).toEqual({ live: 1, most: 2, dialed: 2 });
  });

  it("close what a tab left open", async () => {
    const { tab, echoes } = browser();
    const [first, second] = [tab(), tab()];
    await echo(first, 10);
    echoes.clear();
    await second.open();
    expect(echoes.size).toBe(1);
    second.stop();
    await expect.poll(() => echoes.size).toBe(0);
  });
});
