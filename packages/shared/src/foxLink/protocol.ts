import { hkdf } from "@noble/hashes/hkdf";
import { sha256 } from "@noble/hashes/sha2";

/** What two devices of one person and a relay between them agree on. Runs in Node, browsers, React Native and Workers. */
export const LINK_PROTOCOL = "fox-link.v1";
export const LINK_PATH = "/v1/link";
export const LINK_REGISTRATION_PATH = "/v1/register";
export const LINK_MAX_MESSAGE_BYTES = 128 * 1024 + 16;
/** What one device may send. The relay ends a faster connection, so the client stays below it. */
export interface LinkRate {
  readonly messagesPerSecond: number;
  readonly messagesAtOnce: number;
  readonly bytesPerSecond: number;
  readonly bytesAtOnce: number;
}
export const LINK_RATE: LinkRate = {
  messagesPerSecond: 200,
  messagesAtOnce: 1_000,
  bytesPerSecond: 8 * 1024 * 1024,
  bytesAtOnce: 16 * 1024 * 1024,
};
/** How far a device's clock may be from the relay's. */
export const LINK_CLOCK_WINDOW_MS = 5 * 60_000;

/** `limit` carries the time to try again at, `clock` the relay's own time. */
export const LINK_CLOSE = {
  bad: 4400,
  refused: 4401,
  clock: 4408,
  replaced: 4409,
  ended: 4410,
  limit: 4429,
  off: 4503,
} as const;
/** Text messages from the relay; everything else it sends comes from the other device. */
export type LinkNotice =
  /** `rate` is there when this device may send less than `LINK_RATE`. */
  | { readonly peer: boolean; readonly expiresAt?: number; readonly rate?: LinkRate }
  /** To be answered with `linkMarkAnswer`, which shows that everything before it was read. */
  | { readonly mark: string }
  /** Sent before the same close code, which can take seconds to arrive. `now` is the relay's time. */
  | { readonly close: number; readonly reason: string; readonly now: number };

export const linkMarkAnswer = (mark: string) => `mark ${mark}`;
export type LinkRefusalReason = keyof typeof LINK_CLOSE;

export type LinkAction = "open" | "end" | "alerts-on" | "alerts-off" | "alert";

/** The only texts an alert can show before the phone has opened its details. */
export const LINK_ALERT_TEXTS = {
  "needs-you": "A chat needs you",
  finished: "A chat finished",
  test: "Alerts work",
} as const;
export type LinkAlertText = keyof typeof LINK_ALERT_TEXTS;
export const LINK_MAX_SEALED_LENGTH = 2_800;

export interface LinkAlertBody {
  readonly text: LinkAlertText;
  /** Details only the phone can read, from `sealAlert`. */
  readonly sealed?: string;
}
export interface LinkPhoneBody {
  readonly token: string;
  readonly environment: "production" | "sandbox";
}

/** Two devices that know each other's key, or two that only share a pairing code so far. */
export type LinkRoom = { readonly peer: string; readonly salt: string } | { readonly code: string };

export interface LinkClaim {
  readonly do: LinkAction;
  /** The relay it is meant for, so that one relay cannot use it at another. */
  readonly host: string;
  /** The caller's public key: an uncompressed P-256 point. */
  readonly key: string;
  readonly room: LinkRoom;
  readonly at: number;
  readonly nonce: string;
  /** SHA-256 of the request body; absent without one. */
  readonly body?: string;
  readonly invite?: string;
  /** The device that belongs in this room may come in without access of its own. */
  readonly vouch?: true;
  /** It has no access of its own; the other device vouches for it. */
  readonly guest?: true;
}

const utf8 = (text: string) => new TextEncoder().encode(text);

export const toBase64Url = (bytes: Uint8Array) => {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
};

/** Null unless `text` is exactly what `toBase64Url` writes. */
export const fromBase64Url = (text: string): Uint8Array<ArrayBuffer> | null => {
  if (!/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) return null;
  const binary = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
  const bytes = Uint8Array.from(binary, (letter) => letter.charCodeAt(0));
  return toBase64Url(bytes) === text ? bytes : null;
};

const hashOf = (...parts: ReadonlyArray<string>) =>
  toBase64Url(sha256(utf8(JSON.stringify(["fox-link/1", ...parts]))));

/** The name of a device: a hash of its public key. */
export const linkKeyId = (publicKey: Uint8Array) => toBase64Url(sha256(publicKey));
export const linkBodyHash = (body: string) => toBase64Url(sha256(utf8(body)));

/**
 * A room's name commits to both keys, so a relay can check who belongs in it without having seen
 * either before, and no third key ever fits. The salt makes it unguessable to someone who knows both.
 */
export const linkRoomId = (ownKeyId: string, room: LinkRoom) =>
  "code" in room
    ? hashOf("code", room.code)
    : hashOf("pair", ...[ownKeyId, room.peer].sort(), room.salt);

/** What both sides draw from the secret their pairing left them. The relay sees only `salt`. */
export const linkPairSecrets = (pairSecret: Uint8Array) => ({
  salt: toBase64Url(hkdf(sha256, pairSecret, undefined, "fox-link/1 room", 32)),
  alertKey: hkdf(sha256, pairSecret, undefined, "fox-link/1 alert", 32),
});

/**
 * The meeting place of two devices that share only a pairing code. `slowHash` must be a costly hash
 * of the code (scrypt), because the relay could try codes against what it sees.
 */
export const linkCodeRoom = (slowHash: Uint8Array): LinkRoom => ({
  code: toBase64Url(hkdf(sha256, slowHash, undefined, "fox-link/1 code", 32)),
});

/** What a device signs. The prefix keeps the signature from meaning anything elsewhere. */
export const linkSigningInput = (payload: string) => utf8(`fox-link/1 claim\n${payload}`);
export const linkRegistrationSigningInput = (payload: string) =>
  utf8(`fox-link/1 register\n${payload}`);
export const encodeLinkRegistration = (claim: Pick<LinkClaim, "host" | "key" | "at" | "nonce">) =>
  toBase64Url(utf8(JSON.stringify(claim)));
export const encodeLinkClaim = (claim: LinkClaim) => toBase64Url(utf8(JSON.stringify(claim)));
