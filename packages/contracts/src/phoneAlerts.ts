import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { IsoDateTime, TrimmedNonEmptyString } from "./baseSchemas.ts";

/** Where a phone's service worker reports a test message it received, and a renewed subscription. */
export const PHONE_ALERTS_RECEIVED_PATH = "/api/phone-alerts/received";
export const PHONE_ALERTS_RENEW_PATH = "/api/phone-alerts/renew";

/** What a browser's `PushSubscription.toJSON()` holds. */
export const PhonePushSubscription = Schema.Struct({
  endpoint: TrimmedNonEmptyString.check(Schema.isMaxLength(2_048)),
  keys: Schema.Struct({
    p256dh: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
    auth: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  }),
});
export type PhonePushSubscription = typeof PhonePushSubscription.Type;

const PhoneText = TrimmedNonEmptyString.check(Schema.isMaxLength(200));
/** The words on the lock screen, in the phone's own language: the server has no translations. */
export const PhoneAlertTexts = Schema.Struct({
  completed: PhoneText,
  failed: PhoneText,
  limited: PhoneText,
  input: PhoneText,
  approval: PhoneText,
  guest: PhoneText,
  /** Absent from a phone that turned alerts on before Fox watched pages. */
  watch: Schema.optionalKey(PhoneText),
  /** A question was answered or has lapsed. Absent from a phone whose app is older than this text. */
  answered: Schema.optionalKey(PhoneText),
  test: PhoneText,
});
export type PhoneAlertTexts = typeof PhoneAlertTexts.Type;

const ClockTime = Schema.String.check(Schema.isPattern(/^([01]\d|2[0-3]):[0-5]\d$/));
export const PhoneQuietHours = Schema.Struct({
  start: ClockTime,
  end: ClockTime,
  /** An IANA name, from the browser that set the hours. */
  timeZone: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
});
export type PhoneQuietHours = typeof PhoneQuietHours.Type;

export const PhoneAlertOptions = Schema.Struct({
  chats: Schema.Literals(["all", "pinned"]).pipe(
    Schema.withDecodingDefault(Effect.succeed("all" as const)),
  ),
  onlyWhenNeeded: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  /** Puts the start of the answer or question on the lock screen. */
  showContents: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  quietHours: Schema.NullOr(PhoneQuietHours).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
});
export type PhoneAlertOptions = typeof PhoneAlertOptions.Type;

export const PhoneAlertPhone = Schema.Struct({
  id: TrimmedNonEmptyString,
  label: Schema.NullOr(Schema.String),
  /** This phone is the client that asks. */
  current: Schema.Boolean,
  addedAt: IsoDateTime,
  /** When a test message last arrived on the phone. Null until one has. */
  confirmedAt: Schema.NullOr(IsoDateTime),
});
export type PhoneAlertPhone = typeof PhoneAlertPhone.Type;

export const PhoneAlertStatus = Schema.Struct({
  /** The VAPID public key a phone subscribes with. */
  publicKey: TrimmedNonEmptyString,
  phones: Schema.Array(PhoneAlertPhone),
  options: PhoneAlertOptions,
});
export type PhoneAlertStatus = typeof PhoneAlertStatus.Type;

/**
 * The HTTPS address a phone can open, or what is missing for one:
 * `no-tailscale` not installed, `tailscale-off` not running or signed out, `no-certificates` the
 * tailnet has HTTPS certificates off, `not-shared` nothing serves Fox over HTTPS yet.
 */
export const PhoneAlertAddress = Schema.Union([
  Schema.Struct({ state: Schema.Literal("ready"), url: TrimmedNonEmptyString }),
  Schema.Struct({
    state: Schema.Literals(["no-tailscale", "tailscale-off", "no-certificates", "not-shared"]),
    /** Shares Fox over HTTPS once the rest is in place. */
    command: TrimmedNonEmptyString,
    /** The HTTPS port that `command` uses. Older servers omit it. */
    servePort: Schema.optionalKey(Schema.Number),
    /** Why `tailscale-off`: signed out, or an administrator has to approve this computer. */
    waitsFor: Schema.optionalKey(Schema.Literals(["sign-in", "approval"])),
  }),
]);
export type PhoneAlertAddress = typeof PhoneAlertAddress.Type;

/** Signing the server's computer in to Tailscale, from the first moment to the end. */
export const TailscaleSignIn = Schema.Union([
  Schema.Struct({ state: Schema.Literals(["opening", "signed-in", "failed", "timed-out"]) }),
  Schema.Struct({
    state: Schema.Literals(["waiting", "needs-approval"]),
    /** Tailscale's page for it. */
    url: TrimmedNonEmptyString,
  }),
]);
export type TailscaleSignIn = typeof TailscaleSignIn.Type;

export const PhoneAlertTurnOnInput = Schema.Struct({
  subscription: PhonePushSubscription,
  texts: PhoneAlertTexts,
  /** Set when an app start renews a phone, which must not bring back one a person removed. */
  id: Schema.optionalKey(TrimmedNonEmptyString),
});
export type PhoneAlertTurnOnInput = typeof PhoneAlertTurnOnInput.Type;

/** `id` is null when a renewed phone was removed meanwhile. */
export const PhoneAlertTurnOnResult = Schema.Struct({ id: Schema.NullOr(TrimmedNonEmptyString) });

export const PhoneAlertPhoneInput = Schema.Struct({ id: TrimmedNonEmptyString });

/** `gone`: the phone's browser ended the subscription, so Fox removed the phone. */
export const PhoneAlertSendResult = Schema.Struct({
  result: Schema.Literals(["sent", "gone", "failed"]),
});
export type PhoneAlertSendResult = typeof PhoneAlertSendResult.Type;

export class PhoneAlertError extends Schema.TaggedError<PhoneAlertError>()("PhoneAlertError", {
  reason: Schema.Literals(["storage", "unsupported-endpoint"]),
  cause: Schema.optionalKey(Schema.Defect()),
}) {
  override get message(): string {
    return this.reason === "storage"
      ? "Fox could not read or save the phones that get alerts."
      : "This browser's push service is not one Fox knows.";
  }
}
