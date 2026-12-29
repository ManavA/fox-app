import {
  LINK_CLOCK_WINDOW_MS,
  LINK_PATH,
  LINK_PROTOCOL,
  fromBase64Url,
  linkBodyHash,
  linkKeyId,
  linkRoomId,
  linkSigningInput,
  type LinkAction,
  type LinkClaim,
  type LinkRefusalReason,
  type LinkRoom,
} from "@t3tools/shared/foxLink/protocol";

export interface GateSettings {
  readonly on: boolean;
  /** `invite` lets in only callers with one of `invites`, `open` lets in everybody. */
  readonly access: "invite" | "open";
  readonly invites: ReadonlyArray<string>;
}
export interface GateRequest {
  readonly method: string;
  readonly path: string;
  readonly host: string;
  /** Whether it asks for a WebSocket. */
  readonly socket: boolean;
  /** `Sec-WebSocket-Protocol` for a socket, else `Authorization`. */
  readonly credential: string;
  readonly body: string;
}
export interface Refusal {
  readonly reason: LinkRefusalReason;
  readonly until?: number;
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
}

const MAX_CREDENTIAL_LENGTH = 2_048;
export const MAX_BODY_LENGTH = 4_096;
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

const readClaim = (payload: string): LinkClaim | null => {
  const bytes = fromBase64Url(payload);
  if (bytes === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const claim = value as Record<string, unknown>;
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

const signedBy = async (publicKey: Uint8Array<ArrayBuffer>, signature: string, payload: string) => {
  const bytes = fromBase64Url(signature);
  if (bytes?.length !== 64) return false;
  const algorithm = { name: "ECDSA", namedCurve: "P-256" };
  try {
    const key = await crypto.subtle.importKey("raw", publicKey, algorithm, false, ["verify"]);
    return await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      key,
      bytes,
      linkSigningInput(payload),
    );
  } catch {
    // The point is not on the curve.
    return false;
  }
};

/** Hashes first, so the comparison's time tells nothing about an invite. */
const invited = (settings: GateSettings, invite: string | undefined) =>
  settings.access === "open" ||
  (invite !== undefined &&
    settings.invites.some((known) => linkBodyHash(known) === linkBodyHash(invite)));

const tokenOf = ({ socket, credential }: GateRequest) => {
  if (credential.length > MAX_CREDENTIAL_LENGTH) return null;
  const [scheme, token, ...rest] = credential.split(socket ? /,\s*/ : " ");
  return scheme === (socket ? LINK_PROTOCOL : "Fox") && rest.length === 0 ? (token ?? null) : null;
};

/** Decides about a request from itself alone, before any room or counter is asked. */
export const admit = async (
  request: GateRequest,
  settings: GateSettings,
  now: number,
): Promise<Caller | Refusal> => {
  if (!settings.on) return { reason: "off" };
  if (request.path !== LINK_PATH || request.method !== (request.socket ? "GET" : "POST")) {
    return { reason: "bad" };
  }
  const [payload = "", signature = "", ...rest] = tokenOf(request)?.split(".") ?? [];
  const claim = rest.length === 0 ? readClaim(payload) : null;
  if (
    claim === null ||
    request.socket !== (claim.do === "open") ||
    (claim.body ?? null) !== (request.body === "" ? null : linkBodyHash(request.body))
  ) {
    return { reason: "bad" };
  }
  if (claim.host !== request.host || !invited(settings, claim.invite)) return { reason: "refused" };
  if (Math.abs(claim.at - now) > LINK_CLOCK_WINDOW_MS) return { reason: "clock", until: now };
  const publicKey = fromBase64Url(claim.key);
  if (publicKey?.length !== 65 || !(await signedBy(publicKey, signature, payload))) {
    return { reason: "refused" };
  }
  const key = linkKeyId(publicKey);
  if ("peer" in claim.room && claim.room.peer === key) return { reason: "bad" };
  return {
    action: claim.do,
    key,
    roomId: linkRoomId(key, claim.room),
    room: claim.room,
    nonce: claim.nonce,
    at: claim.at,
  };
};
