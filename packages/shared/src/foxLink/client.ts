import { sha256 } from "@noble/hashes/sha2";
import * as Schema from "effect/Schema";

import {
  LINK_CLOSE,
  LINK_PATH,
  LINK_PROTOCOL,
  LINK_REGISTRATION_PATH,
  encodeLinkClaim,
  encodeLinkRegistration,
  fromBase64Url,
  linkBodyHash,
  linkKeyId,
  linkMarkAnswer,
  linkRegistrationSigningInput,
  linkSigningInput,
  toBase64Url,
  type LinkAction,
  type LinkAlertBody,
  type LinkClaim,
  type LinkNotice,
  type LinkPhoneBody,
  type LinkRate,
  type LinkRoom,
} from "./protocol.ts";
import { Streams, type ByteStream } from "./streams.ts";

export type { ByteStream } from "./streams.ts";

/** This device's key. Only the signature and the public key ever leave the caller. */
export interface LinkIdentity {
  /** An uncompressed P-256 point, 65 bytes. */
  readonly publicKey: Uint8Array;
  /** ECDSA with SHA-256; the raw 64 bytes, not DER. */
  readonly sign: (data: Uint8Array) => Promise<Uint8Array>;
}

/** The part of a WebSocket used here. The `ws` package's fits, and so do a browser's and a phone's. */
export interface LinkSocket {
  binaryType: string;
  onopen: ((event: never) => void) | null;
  onmessage: ((event: { data: unknown } & never) => void) | null;
  onclose: ((event: { code: number; reason: string } & never) => void) | null;
  onerror: ((event: never) => void) | null;
  readonly send: (data: Uint8Array<ArrayBuffer> | string) => void;
  readonly close: () => void;
  /** Free at the relay, so an idle connection costs nothing. Without it a counted message is used. */
  readonly ping?: () => void;
  /** Bytes that still wait to go out. Shows that a slow connection moves. */
  readonly bufferedAmount?: number;
  readonly on?: (event: "pong", listener: () => void) => unknown;
}

/** What the device it runs on gives. */
export interface LinkPlatform {
  readonly socket: (url: string, protocols: Array<string>) => LinkSocket;
  readonly post: (
    url: string,
    init: { readonly authorization: string; readonly body: string },
  ) => Promise<{ readonly status: number; readonly text: string }>;
  readonly now: () => number;
  readonly after: (milliseconds: number, run: () => void) => () => void;
  readonly random: (length: number) => Uint8Array;
}

export interface RelayOptions {
  /** For example `https://relay.foxapp.us`. A setting, so that anybody can run their own. */
  readonly relay: string;
  readonly identity: LinkIdentity;
  readonly room: LinkRoom;
  readonly invite?: string;
  /** Lets in the other device, which has no access to the relay of its own. */
  readonly vouch?: true;
  /** This device has none; the other one vouches for it. */
  readonly guest?: true;
  readonly platform: LinkPlatform;
}

/** `quietMs` is the time since a stream last sent or got something. */
type PingEvery = (quietMs: number) => number;

export type RelayStop = "ended" | "replaced" | "refused" | "stopped";
export type RelayState =
  | { readonly at: "connecting" }
  /** Connected; the other device is not. */
  | { readonly at: "alone" }
  | { readonly at: "ready" }
  /** Used up or switched off at the relay; it tries again then. */
  | { readonly at: "paused"; readonly until: number }
  | { readonly at: "over"; readonly why: RelayStop };

/** `over`: the line will not come back by itself; its state says why. */
export class LinkError extends Schema.TaggedError<LinkError>()("LinkError", {
  reason: Schema.Literals(["other-device-off", "unreachable", "over"]),
}) {
  override get message(): string {
    return `No way to the other device (${this.reason}).`;
  }
}

const PING_EVERY_MS = 50_000;
const ANSWER_WITHIN_MS = 20_000;
const OPEN_WITHIN_MS = 10_000;
const FIRST_RETRY_MS = 1_000;
/** When the relay answers but the connections do not last. */
const LAST_RETRY_MS = 5 * 60_000;
/** Without a network, a try costs the relay nothing. */
const LAST_OFFLINE_RETRY_MS = 60_000;
/** When there is a reason to doubt a connection. Also the shortest time between two such tries. */
const DOUBT_MS = 5_000;
/** The longest somebody waits who opens the app while the connections do not last. */
const LONGEST_URGED_MS = 60_000;
/** An answer waits behind what was sent within this time. */
const BUSY_MS = 60_000;
const BUSY_BYTES = 16 * 1024;
/** A connection that lasted this long was a good one; the next retry is quick again. */
const STEADY_MS = 5 * 60_000;
/** However soon the relay says, and with a clock that is wrong. */
const SHORTEST_PAUSE_MS = 60_000;
/** Also keeps the time within what a timer can hold. */
const LONGEST_PAUSE_MS = 24 * 3_600_000;
/** For TLS over the relay, with opening the stream. */
const RELAY_WITHIN_MS = 25_000;

const parse = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};
const fieldsOf = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};

/** Between 2020 and 2100. Another time would only do harm to whatever counts with it. */
const isTime = (value: unknown): value is number =>
  typeof value === "number" && value > 1_577_836_800_000 && value < 4_102_444_800_000;

const readRate = (value: unknown): LinkRate | null => {
  const { messagesPerSecond, messagesAtOnce, bytesPerSecond, bytesAtOnce } = fieldsOf(value);
  const all = { messagesPerSecond, messagesAtOnce, bytesPerSecond, bytesAtOnce };
  return Object.values(all).every((each) => typeof each === "number" && each >= 1)
    ? (all as LinkRate)
    : null;
};

/** Null for anything a relay of this protocol does not say. */
const readNotice = (text: string): LinkNotice | null => {
  const { peer, mark, close, reason, now, expiresAt, rate } = fieldsOf(parse(text));
  if (typeof peer === "boolean") {
    const known = readRate(rate);
    return {
      peer,
      ...(isTime(expiresAt) ? { expiresAt } : {}),
      ...(known === null ? {} : { rate: known }),
    };
  }
  if (typeof mark === "string") return { mark };
  if (!Number.isInteger(close) || typeof reason !== "string" || !isTime(now)) return null;
  const waits = close === LINK_CLOSE.limit;
  return waits && !isTime(Number(reason)) ? null : { close: close as number, reason, now };
};

const credential = async (
  { relay, identity, room, invite, vouch, guest, platform }: RelayOptions,
  action: LinkAction,
  body: string,
  clockOffset: number,
) => {
  const claim: LinkClaim = {
    do: action,
    host: new URL(relay).host,
    key: toBase64Url(identity.publicKey),
    room,
    at: platform.now() + clockOffset,
    nonce: toBase64Url(platform.random(16)),
    ...(body === "" ? {} : { body: linkBodyHash(body) }),
    ...(invite === undefined ? {} : { invite }),
    ...(vouch === undefined ? {} : { vouch }),
    ...(guest === undefined ? {} : { guest }),
  };
  const payload = encodeLinkClaim(claim);
  return `${payload}.${toBase64Url(await identity.sign(linkSigningInput(payload)))}`;
};

/** The line of one pair to the relay. It stays connected so that the other device can reach this one. */
export class RelayLine {
  readonly #options: RelayOptions & { readonly pingEveryMs?: PingEvery };
  readonly #onStream: ((stream: ByteStream) => void) | undefined;
  readonly #onState: ((state: RelayState) => void) | undefined;
  readonly #onLease: ((expiresAt: number) => void) | undefined;
  readonly #side: 0 | 1;
  readonly #waiting = new Set<() => void>();
  #state: RelayState = { at: "connecting" };
  #socket: LinkSocket | undefined;
  #streams: Streams | undefined;
  #cancelTimer: (() => void) | undefined;
  #retry = FIRST_RETRY_MS;
  #connectedAt: number | undefined;
  #dialedAt = 0;
  /** Whether this try got through to the relay. */
  #reached = false;
  /** Whether an answer to a ping is due. */
  #asked = false;
  /** When `retryNow` last did something. */
  #urgedAt = -Infinity;
  #sentMuchAt = -Infinity;
  #clockOffset = 0;
  /** When a stream last sent or got something. */
  #passedAt = -Infinity;

  /** Connects at once. `onStream` gets what the other device opens; its key is not proven yet. */
  constructor(
    options: RelayOptions & {
      readonly onStream?: (stream: ByteStream) => void;
      readonly onState?: (state: RelayState) => void;
      readonly onLease?: (expiresAt: number) => void;
      /** Only with a code: the computer that shows it is `host`, the one that types it `guest`. */
      readonly role?: "host" | "guest";
      /** How long to wait before asking whether the connection still works. */
      readonly pingEveryMs?: PingEvery;
    },
  ) {
    this.#options = options;
    this.#onStream = options.onStream;
    this.#onState = options.onState;
    this.#onLease = options.onLease;
    const first =
      "peer" in options.room
        ? linkKeyId(options.identity.publicKey) < options.room.peer
        : options.role === "host";
    this.#side = first ? 0 : 1;
    void this.#connect();
  }

  get state() {
    return this.#state;
  }

  /** Resolves when the other device has taken the stream. Prove its key before sending anything. */
  async open(): Promise<ByteStream> {
    let late = false;
    let cancel = () => {};
    const deadline = new Promise<void>((resolve) => {
      cancel = this.#options.platform.after(OPEN_WITHIN_MS, () => {
        late = true;
        resolve();
      });
    });
    try {
      while (this.#state.at === "connecting" && !late) {
        await Promise.race([
          deadline,
          new Promise<void>((resolve) => void this.#waiting.add(resolve)),
        ]);
      }
      const { at } = this.#state;
      if (at === "alone") throw new LinkError({ reason: "other-device-off" });
      if (at === "over") throw new LinkError({ reason: "over" });
      if (at !== "ready") throw new LinkError({ reason: "unreachable" });
      const stream = this.#streams!.open();
      const taken = await Promise.race([
        stream.accepted.then(
          () => true,
          () => false,
        ),
        deadline.then(() => false),
      ]);
      if (taken) return stream;
      stream.close();
      throw new LinkError({ reason: "other-device-off" });
    } finally {
      cancel();
    }
  }

  /**
   * For "the network is back" and "the app was opened": tries at once, or finds out whether the
   * present connection still works. A wait the relay asked for stays.
   */
  retryNow() {
    const { platform } = this.#options;
    if (this.#state.at === "over" || this.#state.at === "paused") return;
    // Without a timer, the signature for a new try is being made.
    if (this.#asked || this.#cancelTimer === undefined) return;
    const socket = this.#connectedAt === undefined ? undefined : this.#socket;
    // The absolute value, because a clock can be set back.
    const since = (time: number) => Math.abs(platform.now() - time);
    const last = Math.min(
      since(this.#urgedAt),
      socket === undefined ? since(this.#dialedAt) : Infinity,
    );
    // Each try costs the relay something once it is reached, so tries that do not last grow apart.
    const pause = this.#reached
      ? Math.min(Math.max(DOUBT_MS, this.#retry), LONGEST_URGED_MS)
      : DOUBT_MS;
    if (last < (socket === undefined ? pause : DOUBT_MS)) {
      if (this.#socket === undefined) this.#retryIn(pause - last);
      return;
    }
    this.#urgedAt = platform.now();
    if (socket !== undefined) {
      const busy = (socket.bufferedAmount ?? 0) > 0 || since(this.#sentMuchAt) < BUSY_MS;
      return this.#ask(socket, busy ? ANSWER_WITHIN_MS : DOUBT_MS);
    }
    this.#drop();
    if (!this.#reached) this.#retry = FIRST_RETRY_MS;
    void this.#connect();
  }

  #retryIn(milliseconds: number) {
    this.#cancelTimer?.();
    this.#cancelTimer = this.#options.platform.after(milliseconds, () => {
      this.#cancelTimer = undefined;
      void this.#connect();
    });
  }

  stop() {
    this.#over("stopped");
  }

  #set(state: RelayState) {
    this.#state = state;
    for (const wake of this.#waiting) wake();
    this.#waiting.clear();
    this.#onState?.(state);
  }

  #over(why: RelayStop) {
    if (this.#state.at === "over") return;
    this.#drop();
    this.#set({ at: "over", why });
  }

  /** Lets go of the present connection, so that nothing late from it counts. */
  #drop() {
    this.#cancelTimer?.();
    this.#cancelTimer = undefined;
    const socket = this.#socket;
    this.#socket = undefined;
    this.#streams?.failAll("The connection was lost.");
    this.#streams = undefined;
    if (socket === undefined) return;
    socket.onopen = socket.onmessage = socket.onclose = null;
    socket.onerror = () => undefined;
    socket.close();
  }

  async #connect() {
    const { relay, platform } = this.#options;
    let token: string;
    try {
      token = await credential(this.#options, "open", "", this.#clockOffset);
    } catch {
      return this.#over("refused");
    }
    if (this.#state.at === "over") return;
    const url = new URL(LINK_PATH, relay);
    url.protocol = url.protocol === "http:" ? "ws:" : "wss:";
    const socket = platform.socket(url.href, [LINK_PROTOCOL, token]);
    this.#socket = socket;
    this.#dialedAt = platform.now();
    this.#reached = false;
    this.#streams = new Streams({
      side: this.#side,
      start: new DataView(platform.random(4).slice().buffer).getUint32(0),
      send: (frame) => {
        if (socket !== this.#socket) return;
        this.#passedAt = platform.now();
        if (frame.length >= BUSY_BYTES) this.#sentMuchAt = platform.now();
        socket.send(frame as Uint8Array<ArrayBuffer>);
      },
      onStream: this.#onStream,
      clock: platform,
    });
    socket.binaryType = "arraybuffer";
    socket.onerror = () => undefined;
    socket.onopen = () => void (this.#reached = true);
    socket.onmessage = ({ data }) => this.#receive(socket, data);
    socket.onclose = ({ code, reason }) => this.#closed(code, reason);
    socket.on?.("pong", () => this.#alive(socket));
    this.#cancelTimer = platform.after(ANSWER_WITHIN_MS, () => this.#closed(1006, ""));
  }

  #receive(socket: LinkSocket, data: unknown) {
    this.#reached = true;
    if (typeof data !== "string") this.#passedAt = this.#options.platform.now();
    this.#alive(socket);
    if (typeof data !== "string") {
      return this.#streams?.receive(new Uint8Array(data as ArrayBuffer));
    }
    if (data === "pong") return;
    const notice = readNotice(data);
    if (notice === null) return this.#closed(1006, "");
    if ("mark" in notice) return socket.send(linkMarkAnswer(notice.mark));
    if ("close" in notice) return this.#closed(notice.close, notice.reason, notice.now);
    if (notice.rate !== undefined) this.#streams?.slowTo(notice.rate);
    if (notice.expiresAt !== undefined) this.#onLease?.(notice.expiresAt);
    this.#connectedAt ??= this.#options.platform.now();
    this.#streams?.failAll("The other device was away.");
    this.#set({ at: notice.peer ? "ready" : "alone" });
  }

  #alive(socket: LinkSocket) {
    if (socket !== this.#socket) return;
    this.#asked = false;
    this.#cancelTimer?.();
    const quietMs = Math.abs(this.#options.platform.now() - this.#passedAt);
    const wait = this.#options.pingEveryMs?.(quietMs) ?? PING_EVERY_MS;
    this.#cancelTimer = this.#options.platform.after(wait, () =>
      this.#ask(socket, Math.min(wait * 2, ANSWER_WITHIN_MS)),
    );
  }

  #ask(socket: LinkSocket, withinMs: number) {
    this.#asked = true;
    if (socket.ping === undefined) socket.send("ping");
    else socket.ping();
    this.#expectAnswer(socket, withinMs);
  }

  #expectAnswer(socket: LinkSocket, withinMs: number) {
    const waiting = socket.bufferedAmount ?? 0;
    this.#cancelTimer?.();
    this.#cancelTimer = this.#options.platform.after(withinMs, () => {
      // Bytes went out in the meantime, so it is slow and not dead.
      if ((socket.bufferedAmount ?? 0) < waiting) {
        return this.#expectAnswer(socket, ANSWER_WITHIN_MS);
      }
      this.#closed(1006, "");
    });
  }

  #closed(code: number, reason: string, relayNow?: number) {
    this.#drop();
    const now = this.#options.platform.now();
    if (relayNow !== undefined) this.#clockOffset = relayNow - now;
    if (this.#connectedAt !== undefined && now - this.#connectedAt >= STEADY_MS) {
      this.#retry = FIRST_RETRY_MS;
    }
    this.#connectedAt = undefined;
    this.#asked = false;
    this.#sentMuchAt = -Infinity;
    switch (code) {
      case LINK_CLOSE.ended:
        return this.#over("ended");
      case LINK_CLOSE.replaced:
        return this.#over("replaced");
      case LINK_CLOSE.refused:
      case LINK_CLOSE.bad:
        return this.#over("refused");
      case LINK_CLOSE.limit:
      case LINK_CLOSE.off:
        return this.#pause(
          (isTime(Number(reason)) ? Number(reason) : 0) - (now + this.#clockOffset),
        );
    }
    const longest = this.#reached ? LAST_RETRY_MS : LAST_OFFLINE_RETRY_MS;
    const wait =
      Math.min(this.#retry, longest) * (0.5 + this.#options.platform.random(1)[0]! / 256);
    this.#retry = Math.min(this.#retry * 2, LAST_RETRY_MS);
    this.#set({ at: "connecting" });
    this.#retryIn(wait);
  }

  #pause(asked: number) {
    const { platform } = this.#options;
    const wait = Math.min(Math.max(asked, SHORTEST_PAUSE_MS, this.#retry), LONGEST_PAUSE_MS);
    // One that is cut again and again must not use up the day.
    this.#retry = Math.min(Math.max(this.#retry, SHORTEST_PAUSE_MS) * 2, LAST_RETRY_MS);
    this.#set({ at: "paused", until: platform.now() + wait });
    this.#cancelTimer = platform.after(wait + platform.random(1)[0]! * 1_000, () => {
      this.#cancelTimer = undefined;
      this.#set({ at: "connecting" });
      void this.#connect();
    });
  }
}

export type RelayAnswer =
  | { readonly ok: true }
  | { readonly ok: false; readonly status: number; readonly reason: string };

const ask = async (options: RelayOptions, action: LinkAction, input?: object) => {
  const body = input === undefined ? "" : JSON.stringify(input);
  const send = async (clockOffset: number) => {
    const { status, text } = await options.platform.post(new URL(LINK_PATH, options.relay).href, {
      authorization: `Fox ${await credential(options, action, body, clockOffset)}`,
      body,
    });
    return { status, answer: fieldsOf(parse(text)) };
  };
  let result = await send(0);
  const { reason, now } = result.answer;
  if (reason === "clock" && isTime(now)) {
    result = await send(now - options.platform.now());
  }
  const { status, answer } = result;
  if (status === 200) return { ok: true } satisfies RelayAnswer;
  return {
    ok: false,
    status,
    reason: String(answer.reason ?? answer.error ?? "unknown"),
  } satisfies RelayAnswer;
};

export type RegistrationAnswer =
  | { readonly ok: true; readonly expiresAt: number }
  | {
      readonly ok: false;
      readonly status: number;
      readonly reason: string;
      readonly until?: number;
    };

export const registerLink = async ({
  relay,
  identity,
  platform,
}: Pick<RelayOptions, "relay" | "identity" | "platform">): Promise<RegistrationAnswer> => {
  const url = new URL(LINK_REGISTRATION_PATH, relay);
  const send = async (at: number) => {
    const payload = encodeLinkRegistration({
      host: url.host,
      key: toBase64Url(identity.publicKey),
      at,
      nonce: toBase64Url(platform.random(16)),
    });
    const signature = await identity.sign(linkRegistrationSigningInput(payload));
    const { status, text } = await platform.post(url.href, {
      authorization: `Fox ${payload}.${toBase64Url(signature)}`,
      body: "",
    });
    return { status, answer: fieldsOf(parse(text)) };
  };
  let { status, answer } = await send(platform.now());
  if (answer.reason === "clock" && isTime(answer.now)) {
    ({ status, answer } = await send(answer.now));
  }
  return status === 200 && isTime(answer.expiresAt)
    ? { ok: true, expiresAt: answer.expiresAt }
    : {
        ok: false,
        status,
        reason: String(answer.reason ?? "unknown"),
        ...(isTime(answer.until) ? { until: answer.until } : {}),
      };
};

/** Ends the pair's room for both. Either device can, also for one that is lost. */
export const endRoom = (options: RelayOptions): Promise<RelayAnswer> => ask(options, "end");
/** The phone says where its alerts go. */
export const turnAlertsOn = (options: RelayOptions, phone: LinkPhoneBody): Promise<RelayAnswer> =>
  ask(options, "alerts-on", phone);
export const turnAlertsOff = (options: RelayOptions): Promise<RelayAnswer> =>
  ask(options, "alerts-off");
/** The computer alerts the phone it is paired with. */
export const sendAlert = (options: RelayOptions, alert: LinkAlertBody): Promise<RelayAnswer> =>
  ask(options, "alert", alert);

/**
 * Reaches a paired device: each direct way first, then the relay. `secure` runs TLS over the bytes
 * and must fail unless the other side holds the paired key; an address may belong to a stranger on
 * another network, and then the next way is tried.
 */
export const openToPeer = async <Secured>(input: {
  readonly direct: ReadonlyArray<() => Promise<ByteStream>>;
  readonly relay: RelayLine | null;
  readonly secure: (stream: ByteStream, way: "direct" | "relay") => Promise<Secured>;
  /** For one direct way, with its TLS. */
  readonly directWithinMs: number;
  readonly platform: Pick<LinkPlatform, "after">;
}): Promise<{ readonly secured: Secured; readonly way: "direct" | "relay" }> => {
  const reach = async (
    connect: () => Promise<ByteStream>,
    way: "direct" | "relay",
    withinMs: number,
  ) => {
    let stream: ByteStream | undefined;
    let late = false;
    let cancel = () => {};
    const attempt = connect().then((connected) => {
      stream = connected;
      if (late) {
        connected.close();
        throw new LinkError({ reason: "unreachable" });
      }
      return input.secure(connected, way);
    });
    const deadline = new Promise<never>((_resolve, reject) => {
      cancel = input.platform.after(withinMs, () => {
        late = true;
        reject(new LinkError({ reason: "unreachable" }));
      });
    });
    try {
      return { secured: await Promise.race([attempt, deadline]), way };
    } catch (cause) {
      attempt.catch(() => undefined);
      stream?.close();
      throw cause;
    } finally {
      cancel();
    }
  };
  for (const connect of input.direct) {
    try {
      return await reach(connect, "direct", input.directWithinMs);
    } catch {
      // The next way.
    }
  }
  const { relay } = input;
  if (relay === null) throw new LinkError({ reason: "unreachable" });
  return reach(() => relay.open(), "relay", RELAY_WITHIN_MS);
};

const SEAL_BLOCK_BYTES = 256;
const aesKey = (key: Uint8Array, use: "encrypt" | "decrypt") =>
  crypto.subtle.importKey("raw", key.slice(), "AES-GCM", false, [use]);
const sealContext = (salt: string) => sha256(new TextEncoder().encode(`fox-link/1 alert ${salt}`));

/**
 * Details of an alert for the phone alone: 12 bytes nonce, then AES-256-GCM. The text is filled up
 * with spaces, so its length says little.
 */
export const sealAlert = async (
  { alertKey, salt }: { readonly alertKey: Uint8Array; readonly salt: string },
  details: unknown,
  random: LinkPlatform["random"],
) => {
  const text = new TextEncoder().encode(JSON.stringify(details));
  const padded = new Uint8Array(Math.ceil((text.length + 1) / SEAL_BLOCK_BYTES) * SEAL_BLOCK_BYTES);
  padded.fill(0x20);
  padded.set(text);
  const iv = random(12).slice();
  const sealed = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: sealContext(salt).slice() },
    await aesKey(alertKey, "encrypt"),
    padded,
  );
  const bytes = new Uint8Array(iv.length + sealed.byteLength);
  bytes.set(iv);
  bytes.set(new Uint8Array(sealed), iv.length);
  return toBase64Url(bytes);
};

/** Null when it was not sealed with this pair's key. */
export const openAlert = async (
  { alertKey, salt }: { readonly alertKey: Uint8Array; readonly salt: string },
  sealed: string,
): Promise<unknown> => {
  const bytes = fromBase64Url(sealed);
  if (bytes === null || bytes.length < 28) return null;
  try {
    const text = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: bytes.slice(0, 12), additionalData: sealContext(salt).slice() },
      await aesKey(alertKey, "decrypt"),
      bytes.slice(12),
    );
    return JSON.parse(new TextDecoder().decode(text)) as unknown;
  } catch {
    return null;
  }
};
