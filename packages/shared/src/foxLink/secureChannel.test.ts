import { describe, expect, it } from "vite-plus/test";

import type { ByteStream } from "./client.ts";
import { linkKeyId } from "./protocol.ts";
import { browserIdentity, makeBrowserKey, secureChannel } from "./secureChannel.ts";
import { Streams } from "./streams.ts";

const SECRET = new Uint8Array(32).fill(7);

/** Two ends of one relayed stream; `relay` sees and can change every message. */
const line = async (relay: (bytes: Uint8Array) => Uint8Array = (bytes) => bytes) => {
  const seen: Array<Uint8Array> = [];
  const clock = {
    now: () => 0,
    after: (milliseconds: number, run: () => void) => {
      // oxlint-disable-next-line effecttsgo/global-timers -- The streams gather small writes for 3 ms.
      const timer = setTimeout(run, milliseconds);
      return () => clearTimeout(timer);
    },
  };
  const send = (to: () => Streams) => (frame: Uint8Array) => {
    const passed = relay(frame.slice());
    seen.push(passed);
    queueMicrotask(() => to().receive(passed));
  };
  const opened = Promise.withResolvers<ByteStream>();
  const browsers: Streams = new Streams({
    side: 0,
    start: 0,
    clock,
    onStream: undefined,
    send: send(() => computers),
  });
  const computers: Streams = new Streams({
    side: 1,
    start: 0,
    clock,
    onStream: opened.resolve,
    send: send(() => browsers),
  });
  const browser = browsers.open();
  return { seen, browser: browser as ByteStream, computer: await opened.promise };
};

const devices = async () => {
  const [browser, computer] = await Promise.all([
    makeBrowserKey().then(browserIdentity),
    makeBrowserKey().then(browserIdentity),
  ]);
  return { browser, computer };
};

const connect = async (
  options: {
    readonly relay?: (bytes: Uint8Array) => Uint8Array;
    readonly browserSecret?: Uint8Array;
    readonly expected?: string;
  } = {},
) => {
  const keys = await devices();
  const ends = await line(options.relay);
  const channels = Promise.all([
    secureChannel({
      stream: ends.browser,
      role: "browser",
      identity: keys.browser,
      secret: options.browserSecret ?? SECRET,
      peer: options.expected ?? linkKeyId(keys.computer.publicKey),
    }),
    secureChannel({
      stream: ends.computer,
      role: "computer",
      identity: keys.computer,
      secret: SECRET,
      peer: null,
    }),
  ]);
  return { ...ends, keys, channels };
};

describe("the channel of a browser inside the relay", () => {
  it("proves both keys and carries large messages that the relay cannot read", async () => {
    const { seen, keys, channels } = await connect();
    const [browser, computer] = await channels;
    expect(linkKeyId(computer.peerKey)).toBe(linkKeyId(keys.browser.publicKey));
    const text = new TextEncoder().encode("a private message ".repeat(20_000));
    const sending = browser.send(text).then(() => browser.end());
    let got = 0;
    for (let part = await computer.receive(); part !== null; part = await computer.receive()) {
      expect(part).toEqual(text.slice(got, got + part.length));
      got += part.length;
    }
    await sending;
    expect(got).toBe(text.length);
    const passed = Buffer.concat(seen).toString("latin1");
    expect(passed).not.toContain("private message");
  });

  it.each([
    ["another secret", { browserSecret: new Uint8Array(32).fill(8) }],
    ["another computer", { expected: linkKeyId(new Uint8Array(65)) }],
  ])("ends with %s", async (_name, options) => {
    await expect((await connect(options)).channels).rejects.toThrow();
  });

  it("ends when the relay changes a byte or cuts the end off", async () => {
    let change = false;
    const { channels, browser: way } = await connect({
      relay: (bytes) => {
        if (change && bytes.length > 20) bytes[bytes.length - 1]! ^= 1;
        return bytes;
      },
    });
    const [browser, computer] = await channels;
    change = true;
    void browser.send(new Uint8Array([1])).catch(() => undefined);
    await expect(computer.receive()).rejects.toThrow("could not be opened");
    change = false;
    void browser.send(new Uint8Array([2])).catch(() => undefined);
    await expect(computer.receive(), "nothing after a gap").rejects.toThrow("could not be opened");
    way.close();

    const cut = await connect();
    const [, waiting] = await cut.channels;
    const missing = expect(waiting.receive()).rejects.toThrow();
    cut.browser.close();
    await missing;
  });
});
