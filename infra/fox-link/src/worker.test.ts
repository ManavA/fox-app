import { Response, type Request } from "miniflare";
import {
  LinkError,
  RelayLine,
  endRoom,
  openAlert,
  openToPeer,
  registerLink,
  sealAlert,
  sendAlert,
  turnAlertsOn,
  type ByteStream,
  type RelayOptions,
  type RelayState,
} from "@t3tools/shared/foxLink/client";
import { linkCodeRoom, linkRoomId, type LinkRoom } from "@t3tools/shared/foxLink/protocol";
import { describe, expect, it, vi } from "vite-plus/test";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- A throwaway Apple key.
import * as NodeCrypto from "node:crypto";

import {
  answerTls,
  dialTls,
  makeDevice,
  makePair,
  nodePlatform,
  type Device,
} from "../testkit/device.ts";
import { socketPair } from "../testkit/directStreams.ts";
import { startWorker } from "../testkit/localWorker.ts";

type Worker = Awaited<ReturnType<typeof startWorker>>;

/** A line whose states a test can wait for. */
const connect = (
  worker: Worker,
  device: Device,
  room: LinkRoom,
  extra: {
    readonly onStream?: (stream: ByteStream) => void;
    readonly role?: "host" | "guest";
    readonly seen?: Array<Buffer | string>;
    readonly invite?: string;
    readonly vouch?: true;
    readonly guest?: true;
    readonly pingEveryMs?: () => number;
    readonly onLease?: (expiresAt: number) => void;
  } = {},
) => {
  const { seen, ...rest } = extra;
  const options: RelayOptions = {
    relay: worker.url,
    identity: device.identity,
    room,
    platform: nodePlatform(seen),
  };
  const waiting = new Set<{ at: RelayState["at"]; resolve: (state: RelayState) => void }>();
  const line = new RelayLine({
    ...options,
    ...rest,
    onState: (state) => {
      for (const wish of waiting) {
        if (wish.at !== state.at) continue;
        waiting.delete(wish);
        wish.resolve(state);
      }
    },
  });
  return {
    line,
    options,
    until: (at: RelayState["at"]) =>
      line.state.at === at
        ? Promise.resolve(line.state)
        : new Promise<RelayState>((resolve) => void waiting.add({ at, resolve })),
    [Symbol.dispose]: () => line.stop(),
  };
};

const resolvers = <A>() => {
  let resolve!: (value: A | PromiseLike<A>) => void;
  const promise = new Promise<A>((take) => {
    resolve = take;
  });
  return { promise, resolve };
};

const platform = nodePlatform();

describe("the relay in Cloudflare's local runtime", () => {
  it("carries TLS from device to device after a stranger answered at the direct address", async () => {
    await using worker = await startWorker();
    const pair = makePair();
    const stranger = makeDevice();
    const seen: Array<Buffer | string> = [];
    const secret = "the text of a private chat ".repeat(40_000);
    using _phone = connect(worker, pair.phone, pair.phoneRoom, {
      seen,
      onStream: (stream) =>
        void answerTls(stream, pair.phone, pair.computer).then((socket) => socket.pipe(socket)),
    });
    using computer = connect(worker, pair.computer, pair.computerRoom, { seen });
    await computer.until("ready");

    const { secured, way } = await openToPeer({
      direct: [
        () => Promise.reject(new Error("no route")),
        async () => {
          const [near, far] = socketPair();
          void answerTls(far, stranger, pair.computer).catch(() => undefined);
          return near;
        },
      ],
      relay: computer.line,
      secure: (stream) => dialTls(stream, pair.computer, pair.phone),
      directWithinMs: 5_000,
      platform,
    });
    expect(way).toBe("relay");

    secured.write(secret);
    let echoed = "";
    for await (const chunk of secured) {
      echoed += String(chunk);
      if (echoed.length >= secret.length) break;
    }
    expect(echoed === secret).toBe(true);
    const relayed = Buffer.concat(seen.map((message) => Buffer.from(message)));
    expect(relayed.length).toBeGreaterThan(secret.length);
    expect(relayed.includes("private chat")).toBe(false);
  });

  it("goes direct when the paired device answers there, and leaves the relay alone", async () => {
    const pair = makePair();
    const { way } = await openToPeer({
      direct: [
        async () => {
          const [near, far] = socketPair();
          void answerTls(far, pair.phone, pair.computer);
          return near;
        },
      ],
      relay: null,
      secure: (stream) => dialTls(stream, pair.computer, pair.phone),
      directWithinMs: 5_000,
      platform,
    });
    expect(way).toBe("direct");
  });

  it("keeps connections and their counts while the room sleeps", async () => {
    await using worker = await startWorker();
    const pair = makePair();
    const got = resolvers<string>();
    using phone = connect(worker, pair.phone, pair.phoneRoom, {
      onStream: (stream) =>
        void stream.readable
          .getReader()
          .read()
          .then(({ value }) => got.resolve(Buffer.from(value!).toString())),
    });
    using computer = connect(worker, pair.computer, pair.computerRoom);
    await computer.until("ready");
    await worker.sleep(linkRoomId(pair.computer.keyId, pair.computerRoom));
    const stream = await computer.line.open();
    await stream.writable.getWriter().write(Buffer.from("awake"));
    expect(await got.promise).toBe("awake");
    await worker.restartBudget();
    await worker.sleep(linkRoomId(pair.computer.keyId, pair.computerRoom));
    computer.line.stop();
    await phone.until("alone");
    phone.line.stop();
    // One more request to each object, so that the reports before it have arrived.
    await endRoom(computer.options);
    await expect
      .poll(async () => (await worker.stored("Budget", "day")).spent)
      .toContainEqual(expect.objectContaining({ subject: "all", connections: 2, messages: 3 }));
  });

  it("sends a large file below the relay's limits, in large messages", async () => {
    await using worker = await startWorker();
    const pair = makePair();
    const size = 24 * 1024 * 1024;
    const got = resolvers<number>();
    const seen: Array<Buffer | string> = [];
    using _phone = connect(worker, pair.phone, pair.phoneRoom, {
      onStream: (stream) =>
        void answerTls(stream, pair.phone, pair.computer).then(async (socket) => {
          let received = 0;
          for await (const chunk of socket) received += (chunk as Buffer).length;
          got.resolve(received);
        }),
    });
    using computer = connect(worker, pair.computer, pair.computerRoom, { seen });
    await computer.until("ready");
    const socket = await dialTls(await computer.line.open(), pair.computer, pair.phone);
    socket.end(Buffer.alloc(size, 7));
    expect(await got.promise).toBe(size);
    expect(seen.length).toBeLessThan((size / (128 * 1024)) * 2);
  });

  it.each(["client ends first", "server ends first", "server leaves at once"])(
    "gives a slow reader over TLS everything, or an error: %s",
    async (how) => {
      await using worker = await startWorker();
      const pair = makePair();
      const size = 300 * 1024;
      using _phone = connect(worker, pair.phone, pair.phoneRoom, {
        onStream: (stream) =>
          void answerTls(stream, pair.phone, pair.computer).then((socket) => {
            socket.resume();
            if (how === "client ends first") {
              socket.once("end", () => socket.end(Buffer.alloc(size)));
            } else if (how === "server ends first") socket.end(Buffer.alloc(size));
            else {
              socket.write(Buffer.alloc(size));
              socket.destroySoon();
            }
          }),
      });
      using computer = connect(worker, pair.computer, pair.computerRoom);
      await computer.until("ready");
      const socket = await dialTls(await computer.line.open(), pair.computer, pair.phone);
      if (how === "client ends first") socket.end("GET");
      let received = 0;
      // Leaving out the end is an error here, so a loss cannot pass for a short answer.
      for await (const chunk of socket) {
        received += (chunk as Buffer).length;
        await new Promise<void>((resolve) => void platform.after(30, resolve));
      }
      expect(received).toBe(size);
    },
  );

  it("tells a writer that the other device has left", async () => {
    await using worker = await startWorker();
    const pair = makePair();
    const left = resolvers<{ readonly written: number }>();
    let written = 0;
    using _phone = connect(worker, pair.phone, pair.phoneRoom, {
      onStream: (stream) =>
        void answerTls(stream, pair.phone, pair.computer).then((socket) => {
          const write = () => {
            while (!socket.destroyed) {
              written += 16_384;
              if (!socket.write(Buffer.alloc(16_384))) return;
            }
          };
          socket.resume().on("drain", write);
          // Without an error when the other device left before the first write.
          socket.on("error", () => undefined).once("close", () => left.resolve({ written }));
          write();
        }),
    });
    using computer = connect(worker, pair.computer, pair.computerRoom);
    await computer.until("ready");
    const socket = await dialTls(await computer.line.open(), pair.computer, pair.phone);
    socket.end(() => socket.destroy());
    const { written: total } = await left.promise;
    expect(total).toBeLessThan(8 * 1024 * 1024);
  });

  it("does not call an answer sent when the line drops under it", async () => {
    await using worker = await startWorker();
    const pair = makePair();
    const written = resolvers<string>();
    using _phone = connect(worker, pair.phone, pair.phoneRoom, {
      onStream: (stream) =>
        void answerTls(stream, pair.phone, pair.computer).then((socket) => {
          socket.on("error", () => undefined).resume();
          socket.once("end", () =>
            socket.write(Buffer.alloc(8 * 1024 * 1024), (error) =>
              written.resolve(error?.message ?? "success"),
            ),
          );
        }),
    });
    using computer = connect(worker, pair.computer, pair.computerRoom);
    await computer.until("ready");
    const socket = await dialTls(await computer.line.open(), pair.computer, pair.phone);
    socket.on("error", () => undefined);
    socket.once("data", () => computer.line.stop());
    socket.end("GET");
    expect(await written.promise).not.toBe("success");
  });

  it("gives up on a TLS handshake that does not finish", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const [near] = socketPair();
      const answered = answerTls(near, makeDevice(), makeDevice());
      const outcome = expect(answered).rejects.toThrow("handshake");
      await vi.advanceTimersByTimeAsync(20_000);
      await outcome;
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives an error over TLS when the line drops in the middle", async () => {
    await using worker = await startWorker();
    const pair = makePair();
    using phone = connect(worker, pair.phone, pair.phoneRoom, {
      onStream: (stream) =>
        void answerTls(stream, pair.phone, pair.computer).then((socket) => {
          socket.on("error", () => undefined);
          socket.write(Buffer.alloc(1_000));
        }),
    });
    using computer = connect(worker, pair.computer, pair.computerRoom);
    await computer.until("ready");
    const socket = await dialTls(await computer.line.open(), pair.computer, pair.phone);
    const read = async () => {
      for await (const _ of socket) phone.line.stop();
    };
    await expect(read()).rejects.toThrow("The other device was away.");
  });

  it("lets two devices with only a code meet, and nobody third", async () => {
    await using worker = await startWorker();
    const room = linkCodeRoom(NodeCrypto.scryptSync("K7QF2M9XR4TD", "fox-link", 32));
    const [host, guest, third] = [makeDevice(), makeDevice(), makeDevice()];
    const answered = resolvers<unknown>();
    using _host = connect(worker, host, room, {
      role: "host",
      onStream: (stream) => answered.resolve(answerTls(stream, host, guest)),
    });
    using joined = connect(worker, guest, room, { role: "guest" });
    await joined.until("ready");
    const stream = await joined.line.open();
    await Promise.all([dialTls(stream, guest, host), answered.promise]);
    using late = connect(worker, third, room, { role: "guest" });
    expect(await late.until("over")).toEqual({ at: "over", why: "refused" });
  });

  it("removes a lost phone for good, and stores no name or address of anybody", async () => {
    await using worker = await startWorker();
    const pair = makePair();
    using phone = connect(worker, pair.phone, pair.phoneRoom);
    using computer = connect(worker, pair.computer, pair.computerRoom);
    await phone.until("ready");
    const roomId = linkRoomId(pair.computer.keyId, pair.computerRoom);
    const kept = JSON.stringify([
      await worker.stored("Room", roomId),
      await worker.stored("Budget", "day"),
    ]);
    expect(kept).not.toMatch(/127\.0\.0\.1|::1/);
    expect(kept).not.toContain(pair.secrets.salt);
    expect(await endRoom(computer.options)).toEqual({ ok: true });
    expect(await phone.until("over")).toEqual({ at: "over", why: "ended" });
    using again = connect(worker, pair.phone, pair.phoneRoom);
    expect(await again.until("over")).toEqual({ at: "over", why: "ended" });
    await expect(again.line.open()).rejects.toBeInstanceOf(LinkError);
  });

  it("takes back one invite and leaves the other", async () => {
    const words = {
      ACCESS: "invite",
      INVITE_LAPTOP: "a-long-enough-word-for-laptop",
      INVITE_PHONE: "a-long-enough-word-for-phone",
    };
    await using worker = await startWorker(words);
    const [first, second] = [makePair(), makePair()];
    using lost = connect(worker, first.phone, first.phoneRoom, {
      invite: "a-long-enough-word-for-phone",
    });
    using kept = connect(worker, second.computer, second.computerRoom, {
      invite: "a-long-enough-word-for-laptop",
    });
    await Promise.all([lost.until("alone"), kept.until("alone")]);
    await worker.change({
      ACCESS: "invite",
      INVITE_LAPTOP: "a-long-enough-word-for-laptop",
      INVITE_PHONE: "",
    });
    expect(await lost.until("over")).toEqual({ at: "over", why: "refused" });
    using again = connect(worker, second.computer, second.computerRoom, {
      invite: "a-long-enough-word-for-laptop",
    });
    await again.until("alone");
  });

  it("slows strangers down by network without slowing down an invited device beside them", async () => {
    await using worker = await startWorker({
      ACCESS: "invite",
      INVITE_LAPTOP: "a-long-enough-word-for-laptop",
    });
    const statuses = [];
    for (let host = 1; host <= 61; host++) {
      // oxlint-disable-next-line effecttsgo/global-fetch -- A stranger without the client.
      const response = await fetch(`${worker.url}/v1/link`, {
        method: "POST",
        headers: { "cf-connecting-ip": `2001:db8:1:2::${host.toString(16)}` },
      });
      statuses.push(response.status);
    }
    expect(statuses.slice(0, 60)).not.toContain(429);
    expect(statuses.at(-1)).toBe(429);
    const pair = makePair();
    using computer = connect(worker, pair.computer, pair.computerRoom, {
      invite: "a-long-enough-word-for-laptop",
    });
    await computer.until("alone");
  });

  it("keeps a browser with a computer that vouches for it when strangers share its address", async () => {
    const word = "a-long-enough-word-for-laptop";
    await using worker = await startWorker({ ACCESS: "invite", INVITE_LAPTOP: word });
    let last = 0;
    for (let tries = 0; tries <= 60; tries++) {
      last = (await platform.post(`${worker.url}/v1/link`, { authorization: "", body: "" })).status;
    }
    expect(last).toBe(429);
    const pair = makePair();
    using computer = connect(worker, pair.computer, pair.computerRoom, {
      invite: word,
      vouch: true,
    });
    await computer.until("alone");
    using phone = connect(worker, pair.phone, pair.phoneRoom, { guest: true });
    await phone.until("ready");
  });

  it("grants relay access to the signed device only when registration is on", async () => {
    await using worker = await startWorker({ ACCESS: "invite" });
    const pair = makePair();
    const signed = async (signer: Device) => {
      const payload = Buffer.from(
        JSON.stringify({
          host: worker.host,
          key: Buffer.from(pair.computer.identity.publicKey).toString("base64url"),
          at: platform.now(),
          nonce: Buffer.from(platform.random(16)).toString("base64url"),
        }),
      ).toString("base64url");
      const signature = await signer.identity.sign(
        new TextEncoder().encode(`fox-link/1 register\n${payload}`),
      );
      return platform.post(`${worker.url}/v1/register`, {
        authorization: `Fox ${payload}.${Buffer.from(signature).toString("base64url")}`,
        body: "",
      });
    };
    expect((await signed(pair.computer)).status).toBe(503);
    await worker.change({ ACCESS: "invite", REGISTRATION: "on" });
    expect((await signed(pair.phone)).status).toBe(403);
    const enrolled = await signed(pair.computer);
    expect(enrolled.status).toBe(200);
    expect(JSON.parse(enrolled.text)).toMatchObject({ expiresAt: expect.any(Number) });
    const lease = resolvers<number>();
    using computer = connect(worker, pair.computer, pair.computerRoom, { onLease: lease.resolve });
    await computer.until("alone");
    expect(await lease.promise).toBe(JSON.parse(enrolled.text).expiresAt);
    using phone = connect(worker, pair.phone, pair.phoneRoom);
    expect(await phone.until("over")).toEqual({ at: "over", why: "refused" });
  });

  it("caps accepted registrations across concurrent requests and can pause or stop access", async () => {
    const settings = {
      ACCESS: "invite",
      REGISTRATION: "on",
      DAILY_REGISTRATIONS: "2",
      DAILY_REGISTRATIONS_PER_NETWORK: "1",
    };
    await using worker = await startWorker(settings);
    const [first, second, third] = [makePair(), makePair(), makePair()];
    const register = (device: Device, network: string) =>
      registerLink({
        relay: worker.url,
        identity: device.identity,
        platform: {
          ...platform,
          post: async (url, { authorization, body }) => {
            // oxlint-disable-next-line effecttsgo/global-fetch -- The local Worker uses the test network address.
            const response = await fetch(url, {
              method: "POST",
              headers: { authorization, "cf-connecting-ip": network },
              body,
            });
            return { status: response.status, text: await response.text() };
          },
        },
      });
    const results = await Promise.all([
      register(first.computer, "2001:db8:1:2::1"),
      register(second.computer, "2001:db8:1:2::2"),
    ]);
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.find((result) => !result.ok)).toMatchObject({ reason: "limit", status: 429 });
    const accepted = results[0]?.ok ? first : second;
    const limited = accepted === first ? second : first;
    expect(await register(accepted.computer, "192.0.2.1")).toMatchObject({
      ok: true,
      expiresAt: expect.any(Number),
    });
    expect(await register(limited.computer, "192.0.2.1")).toMatchObject({
      ok: true,
      expiresAt: expect.any(Number),
    });
    expect(await register(third.computer, "192.0.2.2")).toMatchObject({
      reason: "limit",
      status: 429,
    });

    await worker.change({ ...settings, REGISTRATION: "paused" });
    expect(await register(accepted.computer, "192.0.2.1")).toMatchObject({
      ok: true,
      expiresAt: expect.any(Number),
    });
    expect(await register(third.computer, "192.0.2.2")).toMatchObject({
      reason: "refused",
      status: 403,
    });
    using computer = connect(worker, accepted.computer, accepted.computerRoom);
    await computer.until("alone");

    // A page of another origin may ask, and may read the answer.
    for (const method of ["OPTIONS", "POST"]) {
      // oxlint-disable-next-line effecttsgo/global-fetch -- Talks to the local Worker.
      const { headers } = await fetch(`${worker.url}/v1/register`, { method });
      expect(headers.get("access-control-allow-origin")).toBe("*");
      expect(headers.get("access-control-allow-headers")).toContain("authorization");
    }

    await worker.change({ ...settings, REGISTRATION: "off" });
    expect(await register(accepted.computer, "192.0.2.1")).toMatchObject({
      reason: "off",
      status: 503,
    });
    using retry = connect(worker, accepted.computer, accepted.computerRoom);
    expect(await retry.until("over")).toEqual({ at: "over", why: "refused" });
  });

  it("lets in a browser its invited computer vouches for, which never sees the word", async () => {
    const word = "a-long-enough-word-for-laptop";
    await using worker = await startWorker({ ACCESS: "invite", INVITE_LAPTOP: word });
    const pair = makePair();
    const seen: Array<Buffer | string> = [];
    const asGuest = { guest: true, seen } as const;
    using early = connect(worker, pair.phone, pair.phoneRoom, asGuest);
    expect(await early.until("over")).toEqual({ at: "over", why: "refused" });
    using _computer = connect(worker, pair.computer, pair.computerRoom, {
      invite: word,
      vouch: true,
      onStream: (stream) => void stream.readable.pipeTo(stream.writable).catch(() => undefined),
    });
    await _computer.until("alone");
    using phone = connect(worker, pair.phone, pair.phoneRoom, asGuest);
    await phone.until("ready");
    const stream = await phone.line.open();
    await stream.writable.getWriter().write(Buffer.from("hello"));
    expect(Buffer.from((await stream.readable.getReader().read()).value!).toString()).toBe("hello");
    const large = await phone.line.open();
    const size = 20 * 1024 * 1024;
    const sending = large.writable.getWriter();
    void sending.write(new Uint8Array(size)).then(() => sending.close());
    let echoed = 0;
    for await (const chunk of large.readable) echoed += chunk.length;
    expect(echoed, "it keeps to the slower pace it was told").toBe(size);
    using stranger = connect(worker, makeDevice(), pair.phoneRoom, asGuest);
    expect(await stranger.until("over")).toEqual({ at: "over", why: "refused" });

    await worker.change({ ACCESS: "invite", INVITE_LAPTOP: "" });
    expect(await phone.until("over")).toEqual({ at: "over", why: "refused" });
    expect(Buffer.concat(seen.map((each) => Buffer.from(each))).includes(word)).toBe(false);
  });

  it("answers an idle browser's signs of life without counting them", async () => {
    await using worker = await startWorker();
    const pair = makePair();
    const seen: Array<Buffer | string> = [];
    const browser = nodePlatform(seen);
    let answered = 0;
    using phone = connect(worker, pair.phone, pair.phoneRoom, {
      pingEveryMs: () => 20,
      platform: {
        ...browser,
        socket: (url: string, protocols: Array<string>) => {
          const socket = browser.socket(url, protocols);
          Object.assign(socket, { ping: undefined });
          (socket as unknown as NodeJS.EventEmitter).on("message", (data) => {
            if (String(data) === "pong") answered++;
          });
          return socket;
        },
      },
    } as never);
    await phone.until("alone");
    await expect.poll(() => answered).toBeGreaterThan(5);
    phone.line.stop();
    await endRoom(phone.options);
    expect((await worker.stored("Budget", "day")).spent).toContainEqual(
      expect.objectContaining({ subject: "all", messages: 0 }),
    );
  });

  it("ends open connections when it is switched off", async () => {
    await using worker = await startWorker();
    const pair = makePair();
    using computer = connect(worker, pair.computer, pair.computerRoom);
    await computer.until("alone");
    await worker.change({ SERVICE: "off" });
    expect(await computer.until("paused")).toMatchObject({ at: "paused" });
    expect((await endRoom(computer.options)) as object).toMatchObject({ status: 503 });
  });

  it("sends Apple a fixed text and details only the phone can open", async () => {
    const { privateKey, publicKey } = NodeCrypto.generateKeyPairSync("ec", {
      namedCurve: "P-256",
    });
    const requests: Array<{ readonly request: Request; readonly body: string }> = [];
    let answer = () => new Response(null, { status: 200 });
    await using worker = await startWorker(
      {
        APNS_KEY: privateKey.export({ type: "pkcs8", format: "pem" }) as string,
        APNS_KEY_ID: "KEYID",
        APNS_TEAM_ID: "TEAMID",
        APNS_BUNDLE_ID: "app.example",
      },
      async (request) => {
        requests.push({ request, body: await request.text() });
        return answer();
      },
    );
    const pair = makePair();
    const optionsOf = (device: Device, room: LinkRoom): RelayOptions => ({
      relay: worker.url,
      identity: device.identity,
      room,
      platform,
    });
    const computer = optionsOf(pair.computer, pair.computerRoom);
    const token = "0a".repeat(32);
    await turnAlertsOn(optionsOf(pair.phone, pair.phoneRoom), { token, environment: "production" });

    const details = { chat: "Fix the login of Example Bank" };
    const sealed = await sealAlert(pair.secrets, details, platform.random);
    expect(await sendAlert(computer, { text: "needs-you", sealed })).toEqual({ ok: true });
    expect(await sendAlert(computer, { text: "finished" })).toEqual({ ok: true });
    const [first, second] = requests;
    expect(first!.request.url).toBe(`https://api.push.apple.com/3/device/${token}`);
    expect(first!.request.headers.get("apns-topic")).toBe("app.example");
    const push = JSON.parse(first!.body) as { aps: unknown; sealed: string };
    expect(push.aps).toEqual({
      alert: { title: "Fox", body: "A chat needs you" },
      sound: "default",
      "mutable-content": 1,
    });
    expect(first!.body).not.toContain("Example Bank");
    expect(await openAlert(pair.secrets, push.sealed)).toEqual(details);
    expect(await openAlert(makePair().secrets, push.sealed)).toBeNull();

    const bearer = first!.request.headers.get("authorization")!;
    expect(second!.request.headers.get("authorization")).toBe(bearer);
    const [header, payload, signature] = bearer.replace("bearer ", "").split(".");
    const valid = NodeCrypto.verify(
      "sha256",
      Buffer.from(`${header}.${payload}`),
      { key: publicKey, dsaEncoding: "ieee-p1363" },
      Buffer.from(signature!, "base64url"),
    );
    expect(valid).toBe(true);

    answer = () => Response.json({ reason: "BadDeviceToken" }, { status: 400 });
    expect(await sendAlert(computer, { text: "test" })).toMatchObject({ reason: "BadDeviceToken" });
    expect(await sendAlert(computer, { text: "test" })).toMatchObject({ reason: "no-phone" });
  });

  it("offers no alerts without Apple's key", async () => {
    await using worker = await startWorker();
    const pair = makePair();
    const options = {
      relay: worker.url,
      identity: pair.computer.identity,
      room: pair.computerRoom,
      platform,
    };
    expect(await sendAlert(options, { text: "test" })).toEqual({
      ok: false,
      status: 501,
      reason: "alerts-not-set-up",
    });
  });
});
