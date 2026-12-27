import type { PhonePushSubscription } from "@t3tools/contracts/phoneAlerts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Web Push needs ECDH, HKDF and ES256 on raw P-256 keys, which Effect's crypto does not offer.
import * as NodeCrypto from "node:crypto";

export interface VapidKeys {
  readonly publicKey: string;
  readonly privateKey: string;
}

const RECORD_SIZE = 4_096;
const HEADER_SIZE = 86;
const TAG_SIZE = 16;
/** One record holds the header, the text, its delimiter and the tag. */
export const MAX_PLAINTEXT_BYTES = RECORD_SIZE - HEADER_SIZE - 1 - TAG_SIZE;

const PUSH_HOSTS = new Set(["fcm.googleapis.com", "android.googleapis.com", "web.push.apple.com"]);
const PUSH_HOST_SUFFIXES = [".push.apple.com", ".push.services.mozilla.com", ".notify.windows.com"];

/** Fox posts to this address, so only the browsers' own push services count. */
export function isPushServiceEndpoint(endpoint: string): boolean {
  const url = URL.parse(endpoint);
  if (url === null || url.protocol !== "https:" || url.port || url.username || url.password) {
    return false;
  }
  return (
    PUSH_HOSTS.has(url.hostname) ||
    PUSH_HOST_SUFFIXES.some((suffix) => url.hostname.endsWith(suffix))
  );
}

const bytes = (base64Url: string) => Buffer.from(base64Url, "base64url");

/** Whether a message can be encrypted for these keys: a P-256 point and a 16-byte secret. */
export function areSubscriptionKeysValid(keys: PhonePushSubscription["keys"]): boolean {
  if (bytes(keys.auth).length !== 16) return false;
  try {
    const probe = NodeCrypto.createECDH("prime256v1");
    probe.generateKeys();
    probe.computeSecret(bytes(keys.p256dh));
    return bytes(keys.p256dh).length === 65;
  } catch {
    return false;
  }
}

export function generateVapidKeys(): VapidKeys {
  const ecdh = NodeCrypto.createECDH("prime256v1");
  return {
    publicKey: ecdh.generateKeys("base64url"),
    privateKey: ecdh.getPrivateKey("base64url"),
  };
}

/** RFC 8291 encryption. `fixed` exists to reproduce the worked example in the RFC. */
export function encryptPayload(
  plaintext: Uint8Array,
  keys: PhonePushSubscription["keys"],
  fixed: { readonly salt?: Uint8Array; readonly privateKey?: Uint8Array } = {},
): Uint8Array {
  const phoneKey = bytes(keys.p256dh);
  const sender = NodeCrypto.createECDH("prime256v1");
  if (fixed.privateKey) sender.setPrivateKey(fixed.privateKey);
  else sender.generateKeys();
  const senderKey = sender.getPublicKey();
  const salt = fixed.salt ?? NodeCrypto.randomBytes(16);
  const derive = (secret: Uint8Array, saltBytes: Uint8Array, info: Uint8Array, length: number) =>
    new Uint8Array(NodeCrypto.hkdfSync("sha256", secret, saltBytes, info, length));
  const secret = derive(
    sender.computeSecret(phoneKey),
    bytes(keys.auth),
    Buffer.concat([Buffer.from("WebPush: info\0"), phoneKey, senderKey]),
    32,
  );
  const cipher = NodeCrypto.createCipheriv(
    "aes-128-gcm",
    derive(secret, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16),
    derive(secret, salt, Buffer.from("Content-Encoding: nonce\0"), 12),
  );
  const recordSize = Buffer.alloc(4);
  recordSize.writeUInt32BE(RECORD_SIZE);
  return Buffer.concat([
    salt,
    recordSize,
    Buffer.from([senderKey.length]),
    senderKey,
    cipher.update(plaintext),
    // 0x02 ends the last record.
    cipher.update(Buffer.from([2])),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
}

/** Apple refuses a token without a contact. A person's own address must not go to a push service. */
const VAPID_SUBJECT = "https://github.com/ManavA/fox-app";
const TOKEN_LIFETIME_SECONDS = 12 * 60 * 60;

/** RFC 8292: proves to the push service that the sender holds the key the phone subscribed with. */
export function vapidAuthorization(endpoint: string, vapid: VapidKeys, nowMs: number): string {
  const publicKey = bytes(vapid.publicKey);
  const key = NodeCrypto.createPrivateKey({
    format: "jwk",
    key: {
      kty: "EC",
      crv: "P-256",
      d: vapid.privateKey,
      x: publicKey.subarray(1, 33).toString("base64url"),
      y: publicKey.subarray(33).toString("base64url"),
    },
  });
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const unsigned = `${part({ typ: "JWT", alg: "ES256" })}.${part({
    aud: new URL(endpoint).origin,
    exp: Math.floor(nowMs / 1_000) + TOKEN_LIFETIME_SECONDS,
    sub: VAPID_SUBJECT,
  })}`;
  const signature = NodeCrypto.sign("sha256", Buffer.from(unsigned), {
    key,
    dsaEncoding: "ieee-p1363",
  }).toString("base64url");
  return `vapid t=${unsigned}.${signature}, k=${vapid.publicKey}`;
}

/** Same topic, one waiting message: a phone that was off gets only a chat's latest state. */
export const topicOf = (tag: string) =>
  NodeCrypto.createHash("sha256").update(tag).digest("base64url").slice(0, 32);

export type SendResult = "sent" | "gone" | "failed";

/** Posts one encrypted message to the phone's push service. */
export const send = Effect.fn("WebPush.send")(function* (
  subscription: PhonePushSubscription,
  vapid: VapidKeys,
  message: { readonly payload: string; readonly tag: string },
): Effect.fn.Return<SendResult, never, HttpClient.HttpClient> {
  const http = yield* HttpClient.HttpClient;
  const now = yield* Clock.currentTimeMillis;
  const request = HttpClientRequest.post(subscription.endpoint, {
    headers: {
      "Content-Encoding": "aes128gcm",
      TTL: "86400",
      Urgency: "high",
      Topic: topicOf(message.tag),
      Authorization: vapidAuthorization(subscription.endpoint, vapid, now),
    },
  }).pipe(
    HttpClientRequest.bodyUint8Array(
      encryptPayload(Buffer.from(message.payload), subscription.keys),
      "application/octet-stream",
    ),
  );
  return yield* http.execute(request).pipe(
    Effect.provideService(HttpClient.TracerPropagationEnabled, false),
    // A span would record the endpoint, which lets anyone who holds it reach the phone.
    Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
    Effect.timeout("15 seconds"),
    Effect.flatMap(({ status }) => {
      if (status >= 200 && status < 300) return Effect.succeed("sent" as const);
      if (status === 404 || status === 410) return Effect.succeed("gone" as const);
      return Effect.logWarning("a push service refused a phone alert", { status }).pipe(
        Effect.as("failed" as const),
      );
    }),
    Effect.catch((error) =>
      Effect.logWarning("a phone alert could not be sent", { error: error._tag }).pipe(
        Effect.as("failed" as const),
      ),
    ),
    Effect.scoped,
  );
});
