import { p256 } from "@noble/curves/nist";
import { sha256 } from "@noble/hashes/sha2";
import {
  LINK_ALERT_TEXTS,
  fromBase64Url,
  toBase64Url,
  type LinkAlertBody,
  type LinkPhoneBody,
} from "@t3tools/shared/foxLink/protocol";

export interface AppleKey {
  /** The .p8 file: a PKCS#8 P-256 key in PEM. */
  readonly privateKey: string;
  readonly keyId: string;
  readonly teamId: string;
  readonly bundleId: string;
}
export interface AlertResult {
  /** Apple's own word for what went wrong; null when it took the alert. */
  readonly reason: string | null;
  /** This phone's token will never work again. */
  readonly gone: boolean;
}
export type AlertSender = (
  phone: LinkPhoneBody,
  alert: LinkAlertBody,
  now: number,
) => Promise<AlertResult>;

const HOSTS = {
  production: "https://api.push.apple.com",
  sandbox: "https://api.sandbox.push.apple.com",
};
const TIMEOUT_MS = 10_000;
const ALERT_LIFE_SECONDS = 24 * 3_600;
/** Apple takes a token for an hour and refuses one that changes more often than every 20 minutes. */
const TOKEN_STEP_SECONDS = 30 * 60;
const GONE = new Set(["BadDeviceToken", "Unregistered", "ExpiredToken", "DeviceTokenNotForTopic"]);

const segment = (value: unknown) => toBase64Url(new TextEncoder().encode(JSON.stringify(value)));

const scalarOf = async (pem: string) => {
  const base64 = pem.replaceAll("\\n", "\n").replace(/-----[A-Z ]+-----|\s/g, "");
  const der = Uint8Array.from(atob(base64), (letter) => letter.charCodeAt(0));
  const algorithm = { name: "ECDSA", namedCurve: "P-256" };
  const key = await crypto.subtle.importKey("pkcs8", der, algorithm, true, ["sign"]);
  const { d } = (await crypto.subtle.exportKey("jwk", key)) as JsonWebKey;
  return fromBase64Url(d!)!;
};

/**
 * Every room signs for itself, yet all must show Apple the same token. The same time and a signature
 * without randomness (RFC 6979, which WebCrypto does not offer) give that without shared state.
 */
const providerToken = (scalar: Uint8Array, { keyId, teamId }: AppleKey, now: number) => {
  const seconds = Math.floor(now / 1_000);
  const issuedAt = seconds - (seconds % TOKEN_STEP_SECONDS);
  const input = `${segment({ alg: "ES256", kid: keyId })}.${segment({ iss: teamId, iat: issuedAt })}`;
  const digest = sha256(new TextEncoder().encode(input));
  return `${input}.${toBase64Url(p256.sign(digest, scalar, { prehash: false }).toCompactRawBytes())}`;
};

const reasonIn = (text: string) => {
  try {
    const { reason } = JSON.parse(text) as { reason?: unknown };
    return typeof reason === "string" ? reason : null;
  } catch {
    return null;
  }
};

/** Sends one of the fixed texts. `sealed` goes along unread for the phone to open and show instead. */
export const makeAlertSender = (key: AppleKey, send: typeof fetch): AlertSender => {
  let scalar: Promise<Uint8Array> | undefined;
  return async (phone, alert, now) => {
    let response: Response;
    let text: string;
    try {
      scalar ??= scalarOf(key.privateKey);
      const token = providerToken(await scalar, key, now);
      response = await send(`${HOSTS[phone.environment]}/3/device/${phone.token}`, {
        method: "POST",
        headers: {
          authorization: `bearer ${token}`,
          "apns-topic": key.bundleId,
          "apns-push-type": "alert",
          "apns-priority": "10",
          "apns-expiration": String(Math.floor(now / 1_000) + ALERT_LIFE_SECONDS),
        },
        body: JSON.stringify({
          aps: {
            alert: { title: "Fox", body: LINK_ALERT_TEXTS[alert.text] },
            sound: "default",
            ...(alert.sealed === undefined ? {} : { "mutable-content": 1 }),
          },
          ...(alert.sealed === undefined ? {} : { sealed: alert.sealed }),
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      text = await response.text();
    } catch {
      return { reason: "Unreachable", gone: false };
    }
    if (response.ok) return { reason: null, gone: false };
    const reason = reasonIn(text) ?? `Status${response.status}`;
    return { reason, gone: response.status === 410 || GONE.has(reason) };
  };
};
