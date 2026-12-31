import {
  LINK_CLOCK_WINDOW_MS,
  LINK_PATH,
  LINK_PROTOCOL,
  fromBase64Url,
  linkBodyHash,
  linkKeyId,
  linkRoomId,
  linkSigningInput,
  linkRegistrationSigningInput,
  type LinkAction,
  type LinkClaim,
  type LinkRefusalReason,
  type LinkRoom,
} from "@t3tools/shared/foxLink/protocol";

import type { Allowance } from "./limits.ts";
import type { RegistrationDecision } from "./registration.ts";

export interface GateSettings {
  readonly on: boolean;
  /** `invite` lets in only callers with one of `invites`, `open` lets in everybody. */
  readonly access: "invite" | "open";
  /** Each word with its name, so that one can be taken back alone. */
  readonly invites: ReadonlyArray<{ readonly name: string; readonly word: string }>;
}

const INVITE_PREFIX = "INVITE_";
/** Words that could be guessed let nobody in. */
const isHardToGuess = (word: string) => word.length >= 20 && new Set(word).size >= 8;

/** From environment variables; each `INVITE_<NAME>` is one word. */
export const readSettings = (variables: Readonly<Record<string, unknown>>): GateSettings => ({
  on: variables.SERVICE === "on",
  access: variables.ACCESS === "open" ? "open" : "invite",
  invites: Object.entries(variables).flatMap(([name, word]) =>
    name.startsWith(INVITE_PREFIX) && typeof word === "string" && isHardToGuess(word.trim())
      ? [{ name: name.slice(INVITE_PREFIX.length), word: word.trim() }]
      : [],
  ),
});
export interface GateRequest {
  readonly method: string;
  readonly path: string;
  readonly host: string;
  /** Whether it asks for a WebSocket. */
  readonly socket: boolean;
  /** `Sec-WebSocket-Protocol` for a socket, else `Authorization`. */
  readonly credential: string;
}
export interface Refusal {
  readonly reason: LinkRefusalReason;
  readonly until?: number;
  /** Which daily limit was reached. */
  readonly what?: keyof Allowance;
  /** The whole service is used up until then, so nobody needs to ask again. */
  readonly everybody?: boolean;
}
/** A claim whose signature, time and audience were checked. */
export interface Caller {
  readonly action: LinkAction;
  readonly key: string;
  readonly roomId: string;
  readonly room: LinkRoom;
  readonly nonce: string;
  readonly at: number;
  /** The word it came with, from `inviteOf`; null when none is needed. */
  readonly invite: string | null;
  /** Hash of the body that was signed; null for none. */
  readonly body: string | null;
  readonly registration?: { readonly expiresAt: number };
  /** It has no invite. The room lets it in if the other device vouches for it. */
  readonly guest?: true;
  readonly vouch?: true;
}

const MAX_CREDENTIAL_LENGTH = 2_048;
const MAX_BODY_BYTES = 4_096;
const ACTIONS: ReadonlyArray<string> = [
  "open",
  "end",
  "alerts-on",
  "alerts-off",
  "alert",
] satisfies ReadonlyArray<LinkAction>;

const isHash = (value: unknown): value is string =>
  typeof value === "string" && fromBase64Url(value)?.length === 32;

const readRoom = (value: unknown): LinkRoom | null => {
  if (typeof value !== "object" || value === null) return null;
  const { peer, salt, code } = value as Record<string, unknown>;
  if (isHash(code)) return { code };
  return isHash(peer) && isHash(salt) ? { peer, salt } : null;
};

const readPayload = (payload: string) => {
  const bytes = fromBase64Url(payload);
  if (bytes === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
};
const readClaim = (payload: string): LinkClaim | null => {
  const claim = readPayload(payload);
  if (claim === null) return null;
  const room = readRoom(claim.room);
  const nonce = typeof claim.nonce === "string" ? fromBase64Url(claim.nonce) : null;
  if (
    room === null ||
    nonce?.length !== 16 ||
    !ACTIONS.includes(claim.do as string) ||
    typeof claim.host !== "string" ||
    typeof claim.key !== "string" ||
    !Number.isSafeInteger(claim.at) ||
    (claim.body !== undefined && !isHash(claim.body)) ||
    (claim.invite !== undefined && typeof claim.invite !== "string")
  ) {
    return null;
  }
  return { ...(claim as unknown as LinkClaim), room };
};

export const readRegistration = async (
  request: GateRequest,
  now: number,
): Promise<{ readonly key: string; readonly at: number } | Refusal> => {
  const [payload = "", signature = "", ...rest] = partsOf(request);
  const value = rest.length === 0 ? readPayload(payload) : null;
  if (value === null) return { reason: "bad" };
  const { host, key, at, nonce } = value;
  const publicKey = typeof key === "string" ? fromBase64Url(key) : null;
  if (
    publicKey?.length !== 65 ||
    typeof nonce !== "string" ||
    fromBase64Url(nonce)?.length !== 16 ||
    typeof host !== "string" ||
    typeof at !== "number" ||
    !Number.isSafeInteger(at)
  )
    return { reason: "bad" };
  if (host !== request.host) return { reason: "refused" };
  if (Math.abs(at - now) > LINK_CLOCK_WINDOW_MS) return { reason: "clock", until: now };
  if (!(await signedBy(publicKey, signature, linkRegistrationSigningInput(payload)))) {
    return { reason: "refused" };
  }
  return { key: linkKeyId(publicKey), at };
};

const signedBy = async (
  publicKey: Uint8Array<ArrayBuffer>,
  signature: string,
  input: Uint8Array<ArrayBuffer>,
) => {
  const bytes = fromBase64Url(signature);
  if (bytes?.length !== 64) return false;
  const algorithm = { name: "ECDSA", namedCurve: "P-256" };
  try {
    const key = await crypto.subtle.importKey("raw", publicKey, algorithm, false, ["verify"]);
    return await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, bytes, input);
  } catch {
    // The point is not on the curve.
    return false;
  }
};

/** A word's name and hash, so that a new word under an old name is another invite. */
const tagOf = ({ name, word }: GateSettings["invites"][number]) =>
  `${name}:${linkBodyHash(word).slice(0, 12)}`;

/** Whether a connection that came with this invite may go on. */
export const stillInvited = (settings: GateSettings, invite: string | null) =>
  settings.access === "open" || settings.invites.some((known) => tagOf(known) === invite);

/** Hashes first, so the comparison's time tells nothing about a word. */
const findInvite = ({ invites }: GateSettings, word: string | undefined) => {
  if (word === undefined) return null;
  const known = invites.find((invite) => linkBodyHash(invite.word) === linkBodyHash(word));
  return known === undefined ? null : tagOf(known);
};

const tokenOf = ({ socket, credential }: GateRequest) => {
  if (credential.length > MAX_CREDENTIAL_LENGTH) return null;
  const [scheme, token, ...rest] = credential.split(socket ? /,\s*/ : " ");
  return scheme === (socket ? LINK_PROTOCOL : "Fox") && rest.length === 0 ? (token ?? null) : null;
};

const partsOf = (request: GateRequest) => tokenOf(request)?.split(".") ?? [];

/** The invite a request came with, before its signature is looked at. Null without a valid one. */
export const inviteOf = (request: GateRequest, settings: GateSettings) =>
  settings.access === "open"
    ? null
    : findInvite(settings, readClaim(partsOf(request)[0] ?? "")?.invite);

/** Whose key a guest claims, before its signature is looked at. Null for any other request. */
export const guestOf = (request: GateRequest) => {
  const claim = readClaim(partsOf(request)[0] ?? "");
  return claim?.guest === true ? claim.key : null;
};

/** The body the caller signed; null when it is another one or too long. Reads no more than allowed. */
export const readBody = async (
  stream: ReadableStream<Uint8Array> | null,
  caller: Pick<Caller, "body">,
) => {
  const chunks: Array<Uint8Array> = [];
  let size = 0;
  if (stream !== null) {
    for await (const chunk of stream) {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) return null;
      chunks.push(chunk);
    }
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.length;
  }
  const text = new TextDecoder().decode(bytes);
  return caller.body === (text === "" ? null : linkBodyHash(text)) ? text : null;
};

/** Decides about a request from its head alone, before its body is read or any room is asked. */
export const admit = async (
  request: GateRequest,
  settings: GateSettings,
  now: number,
  registered?: (key: string) => Promise<RegistrationDecision>,
): Promise<Caller | Refusal> => {
  if (!settings.on) return { reason: "off" };
  if (request.path !== LINK_PATH || request.method !== (request.socket ? "GET" : "POST")) {
    return { reason: "bad" };
  }
  const [payload = "", signature = "", ...rest] = partsOf(request);
  const claim = rest.length === 0 ? readClaim(payload) : null;
  if (claim === null || request.socket !== (claim.do === "open")) return { reason: "bad" };
  if (request.socket && claim.body !== undefined) return { reason: "bad" };
  const invite = settings.access === "open" ? null : findInvite(settings, claim.invite);
  const invited = stillInvited(settings, invite);
  const guest = !invited && claim.guest === true && claim.do === "open";
  if (claim.host !== request.host || (!invited && !guest && registered === undefined)) {
    return { reason: "refused" };
  }
  if (Math.abs(claim.at - now) > LINK_CLOCK_WINDOW_MS) return { reason: "clock", until: now };
  const publicKey = fromBase64Url(claim.key);
  if (
    publicKey?.length !== 65 ||
    !(await signedBy(publicKey, signature, linkSigningInput(payload)))
  ) {
    return { reason: "refused" };
  }
  const key = linkKeyId(publicKey);
  if ("peer" in claim.room && claim.room.peer === key) return { reason: "bad" };
  const registration = invited || guest ? undefined : await registered?.(key);
  if (registration !== undefined && "reason" in registration) return registration;
  return {
    ...(registration === undefined ? {} : { registration }),
    ...(guest ? { guest } : claim.vouch === true ? { vouch: true } : {}),
    action: claim.do,
    key,
    roomId: linkRoomId(key, claim.room),
    room: claim.room,
    nonce: claim.nonce,
    at: claim.at,
    invite,
    body: claim.body ?? null,
  };
};
