import { RelayLine, type LinkIdentity, type LinkPlatform } from "./client.ts";
import {
  fromBase64Url,
  linkCodeRoom,
  linkKeyId,
  linkPairSecrets,
  toBase64Url,
} from "./protocol.ts";
import { OwnWay, TabWay, type LinkWay, type TabPlatform } from "./browserTabs.ts";
import {
  CHANNEL_HINT_BYTES,
  ChannelError,
  secureChannel,
  type SecureChannel,
} from "./secureChannel.ts";

/** What a browser asks for over its own stream. One stream carries one request or one socket. */
export type BrowserAsk =
  /** With the secret of the code alone. The computer answers with the secret of the pair. */
  | { readonly do: "join" }
  | {
      readonly do: "request";
      readonly method: string;
      readonly path: string;
      readonly headers: ReadonlyArray<readonly [string, string]>;
    }
  | { readonly do: "socket"; readonly path: string };
export type BrowserAnswer =
  | { readonly joined: string }
  | { readonly refused: JoinRefusal }
  | { readonly status: number; readonly headers: ReadonlyArray<readonly [string, string]> }
  | { readonly open: true };

/**
 * Why a code did not let a browser in: another one had it or it was withdrawn, the computer has all
 * the browsers it takes, the relay's day is used up, or the relay did not open a room.
 */
const JOIN_REFUSALS = ["used", "full", "limit", "unreachable"] as const;
export type JoinRefusal = (typeof JOIN_REFUSALS)[number];
export class JoinRefused extends ChannelError {
  readonly why: JoinRefusal;
  constructor(why: JoinRefusal) {
    super(`The computer refused this code (${why}).`);
    this.why = why;
  }
}

/** Pictures, sound and other files of a chat. The signature in the address says what may be read. */
export const RELAY_FILE_PATH = "/api/assets/";
/** The largest answer to one request for such a file, and the largest upload. Larger media comes in ranges. */
export const RELAY_FILE_MAX_BYTES = 32 * 1024 * 1024;

/** Parts of a socket's message start with one of these. */
export const SOCKET_PART = { text: 0, binary: 1, close: 2, more: 4 } as const;
const PART_BYTES = 32 * 1024;
/** The relay answers these for nothing, but each wakes a phone's radio. */
const BUSY_PING_MS = 5_000;
const IDLE_PING_MS = 15_000;
const BUSY_MS = 60_000;

const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
const decode = (bytes: Uint8Array) => JSON.parse(new TextDecoder().decode(bytes)) as unknown;

export const sendJson = (channel: SecureChannel, value: BrowserAsk | BrowserAnswer) =>
  channel.send(encode(value));
export const receiveJson = async (channel: SecureChannel): Promise<Record<string, unknown>> => {
  const bytes = await channel.receive();
  const value = bytes === null ? null : decode(bytes);
  if (typeof value !== "object" || value === null) throw new ChannelError("An answer is missing.");
  return value as Record<string, unknown>;
};

const withKind = (kind: number, bytes: Uint8Array) => {
  const part = new Uint8Array(bytes.length + 1);
  part[0] = kind;
  part.set(bytes, 1);
  return part;
};

export const sendSocketMessage = async (channel: SecureChannel, data: string | Uint8Array) => {
  const kind = typeof data === "string" ? SOCKET_PART.text : SOCKET_PART.binary;
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  let at = 0;
  const sent: Array<Promise<void>> = [];
  do {
    const next = at + PART_BYTES;
    const more = next < bytes.length ? SOCKET_PART.more : 0;
    sent.push(channel.send(withKind(kind | more, bytes.subarray(at, next))));
    at = next;
  } while (at < bytes.length);
  await Promise.all(sent);
};
export const sendSocketClose = (channel: SecureChannel, code: number, reason: string) =>
  channel.send(withKind(SOCKET_PART.close, encode({ code, reason })));

export type SocketEvent =
  | { readonly data: string | Uint8Array<ArrayBuffer> }
  | { readonly close: { readonly code: number; readonly reason: string } };

/** Calls `onEvent` for each whole message until the other side closes. */
export const readSocket = async (
  channel: SecureChannel,
  maxBytes: number,
  onEvent: (event: SocketEvent) => void,
) => {
  let parts: Array<Uint8Array> = [];
  let size = 0;
  for (let part = await channel.receive(); part !== null; part = await channel.receive()) {
    const kind = part[0] ?? 0;
    const body = part.subarray(1);
    if (kind === SOCKET_PART.close) {
      const { code, reason } = decode(body) as { code: number; reason: string };
      return onEvent({ close: { code, reason } });
    }
    parts.push(body);
    size += body.length;
    if (size > maxBytes) throw new ChannelError("A message is too large.");
    if ((kind & SOCKET_PART.more) !== 0) continue;
    const whole = new Uint8Array(size);
    let at = 0;
    for (const piece of parts) {
      whole.set(piece, at);
      at += piece.length;
    }
    parts = [];
    size = 0;
    onEvent({
      data: (kind & SOCKET_PART.binary) !== 0 ? whole : new TextDecoder().decode(whole),
    });
  }
  onEvent({ close: { code: 1006, reason: "" } });
};

/** What the QR holds after `#`, which a browser never sends to the page's server. */
export interface BrowserInvitation {
  readonly relay: string;
  readonly secret: string;
  /** Names the room that all codes of this computer use. */
  readonly door: string;
  /** The first half of the hash of the computer's key, by which a browser finds the key it has for it. */
  readonly computer: string;
}
/** What the browser keeps afterwards. */
export interface BrowserPair {
  readonly relay: string;
  /** The hash of the computer's key. */
  readonly computer: string;
  readonly secret: string;
}

export const COMPUTER_ID_BYTES = 16;
export const shortComputerId = (computer: string) =>
  toBase64Url(fromBase64Url(computer)!.slice(0, COMPUTER_ID_BYTES));
/** Tells the computer which of its codes a browser has, without showing it to the relay. */
export const codeHint = (secret: Uint8Array) => {
  const room = linkCodeRoom(secret);
  return fromBase64Url("code" in room ? room.code : "")!.slice(0, CHANNEL_HINT_BYTES);
};

/** Joins with the secret from the QR. It works for one browser key. */
export const joinComputer = async (input: {
  readonly invitation: BrowserInvitation;
  readonly identity: LinkIdentity;
  readonly platform: LinkPlatform;
}): Promise<BrowserPair> => {
  const { invitation, identity, platform } = input;
  const secret = fromBase64Url(invitation.secret);
  const door = fromBase64Url(invitation.door);
  if (secret?.length !== 32 || !door || !fromBase64Url(invitation.computer)) {
    throw new ChannelError("This code is not complete.");
  }
  const line = new RelayLine({
    relay: invitation.relay,
    identity,
    room: linkCodeRoom(door),
    role: "guest",
    guest: true,
    platform,
  });
  try {
    const stream = await line.open();
    const channel = await secureChannel({
      stream,
      role: "browser",
      identity,
      secret,
      hint: codeHint(secret),
      peer: null,
    });
    const computer = linkKeyId(channel.peerKey);
    if (shortComputerId(computer) !== invitation.computer) {
      throw new ChannelError("Another computer answered.");
    }
    await sendJson(channel, { do: "join" });
    const { joined, refused } = await receiveJson(channel);
    const why = JOIN_REFUSALS.find((known) => known === refused);
    if (why !== undefined) throw new JoinRefused(why);
    if (typeof joined !== "string" || fromBase64Url(joined)?.length !== 32) {
      throw new ChannelError("The computer refused this code.");
    }
    return { relay: invitation.relay, computer, secret: joined };
  } finally {
    line.stop();
  }
};

/**
 * The host name in a paired browser's requests. No name server knows it, so nothing leaves by
 * mistake. The computer checks a sign-in's key proof against the same address.
 */
export const COMPUTER_HOST_SUFFIX = ".fox-link.invalid";
export const computerHost = (computer: string) =>
  `${Array.from(fromBase64Url(computer)!.subarray(0, COMPUTER_ID_BYTES), (byte) => byte.toString(16).padStart(2, "0")).join("")}${COMPUTER_HOST_SUFFIX}`;

export const pairRoomOf = (peer: string, secret: Uint8Array) => ({
  peer,
  salt: linkPairSecrets(secret).salt,
});

/** The way of a paired browser to its computer. It connects when first used. */
export class ComputerTunnel {
  readonly #pair: BrowserPair;
  readonly #identity: LinkIdentity;
  readonly #secret: Uint8Array;
  readonly #way: LinkWay;

  /** With `tabs`, all tabs of this browser use one connection. */
  constructor(
    pair: BrowserPair,
    identity: LinkIdentity,
    platform: LinkPlatform,
    tabs?: TabPlatform,
  ) {
    this.#pair = pair;
    this.#identity = identity;
    this.#secret = fromBase64Url(pair.secret)!;
    const room = pairRoomOf(pair.computer, this.#secret);
    const own = () =>
      new OwnWay(
        () =>
          new RelayLine({
            relay: pair.relay,
            identity,
            room,
            guest: true,
            platform,
            pingEveryMs: (quietMs) => (quietMs < BUSY_MS ? BUSY_PING_MS : IDLE_PING_MS),
          }),
        platform.now,
      );
    this.#way = tabs === undefined ? own() : new TabWay(room.salt, own, tabs, platform);
  }

  /** Tells one pair with a computer from a later one. */
  get secret() {
    return this.#pair.secret;
  }

  /** The network is back or the page was opened. */
  retryNow() {
    this.#way.retryNow();
  }
  stop() {
    this.#way.stop();
  }

  async #ask(ask: BrowserAsk, signal?: AbortSignal | null) {
    const stream = await this.#way.open();
    if (signal?.aborted) {
      stream.close();
      throw signal.reason;
    }
    signal?.addEventListener("abort", () => stream.close(), { once: true });
    const channel = await secureChannel({
      stream,
      role: "browser",
      identity: this.#identity,
      secret: this.#secret,
      peer: this.#pair.computer,
    });
    await sendJson(channel, ask);
    return channel;
  }

  /** `onSent` hears how many bytes of the request's body have left so far. */
  async fetch(request: Request, onSent?: (bytes: number) => void): Promise<Response> {
    const url = new URL(request.url);
    const channel = await this.#ask(
      {
        do: "request",
        method: request.method,
        path: url.pathname + url.search,
        headers: [...request.headers],
      },
      request.signal,
    );
    const sending = (async () => {
      // Firefox has no `body` on a request.
      const content = request.body ?? new Blob([await request.arrayBuffer()]).stream();
      const reader = content.getReader();
      let sent = 0;
      for (let part = await reader.read(); part.value; part = await reader.read()) {
        for (let at = 0; at < part.value.length; at += PART_BYTES) {
          const piece = part.value.subarray(at, at + PART_BYTES);
          await channel.send(piece);
          onSent?.((sent += piece.length));
        }
      }
      await channel.end();
    })();
    sending.catch(() => undefined);
    const { status, headers } = (await receiveJson(channel)) as unknown as Extract<
      BrowserAnswer,
      { readonly status: number }
    >;
    const body = new ReadableStream<Uint8Array>({
      pull: async (controller) => {
        const part = await channel.receive();
        if (part === null) {
          controller.close();
          channel.close();
        } else controller.enqueue(part);
      },
      cancel: () => channel.close(),
    });
    const bare = status === 204 || status === 205 || status === 304 || request.method === "HEAD";
    return new Response(bare ? null : body, {
      status,
      headers: headers.map(([name, value]) => [name, value] as [string, string]),
    });
  }

  /** Opens a socket at `path`; `onEvent` ends with a close. */
  async socket(path: string, onEvent: (event: SocketEvent) => void) {
    const channel = await this.#ask({ do: "socket", path });
    const answer = await receiveJson(channel);
    if (answer.open !== true) {
      channel.close();
      throw new ChannelError("The computer refused the connection.");
    }
    return {
      channel,
      /** Resolves once the socket is over. */
      read: () => readSocket(channel, Number.MAX_SAFE_INTEGER, onEvent),
    };
  }
}

export const newLinkSecret = (random: LinkPlatform["random"]) => toBase64Url(random(32));
