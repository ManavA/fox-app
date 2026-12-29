// oxlint-disable-next-line effecttsgo/node-builtin-import -- Effect Crypto has no scrypt.
import * as NodeCrypto from "node:crypto";

import { PAIRING_CODE_ALPHABET, PAIRING_CODE_LENGTH } from "@t3tools/contracts/auth";
import { PAIRING_PROTOCOL } from "@t3tools/contracts/pairing";
import * as Effect from "effect/Effect";

/** 32 letters, so a random byte maps to one evenly. */
export const makeCode = () =>
  Array.from(
    NodeCrypto.randomBytes(PAIRING_CODE_LENGTH),
    (byte) => PAIRING_CODE_ALPHABET[byte % PAIRING_CODE_ALPHABET.length],
  ).join("");

const cleanCode = (typed: string) => typed.toUpperCase().replace(/[^A-Z0-9]/g, "");

/**
 * Slow on purpose. A device that a person gave the code's proof to can only guess the code, all
 * 60 bits of it, and each guess costs this.
 */
export const codeKey = (code: string, salt: string) =>
  Effect.callback<Buffer>((resume) => {
    NodeCrypto.scrypt(
      cleanCode(code),
      Buffer.from(salt, "base64url"),
      32,
      { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 },
      (error, key) => resume(error === null ? Effect.succeed(key) : Effect.die(error)),
    );
  });

export interface PairTranscript {
  /** The certificates of the connection the two really have. */
  readonly host: string;
  readonly joiner: string;
  readonly hostNonce: string;
  readonly joinerNonce: string;
}

/**
 * Shows that its maker knows the code and sees this very connection. A device between the two
 * has other certificates on each side, so a proof it passes on fits neither.
 */
export const proofOf = (
  key: Uint8Array,
  use: "join" | "host" | "digits",
  { host, joiner, hostNonce, joinerNonce }: PairTranscript,
) =>
  NodeCrypto.createHmac("sha256", key)
    .update(
      JSON.stringify(["fox-pair", PAIRING_PROTOCOL, use, host, joiner, hostNonce, joinerNonce]),
    )
    .digest("base64url");

export const sameProof = (left: string, right: string) => {
  const [a, b] = [Buffer.from(left), Buffer.from(right)];
  return a.length === b.length && NodeCrypto.timingSafeEqual(a, b);
};

/** Four digits both people can compare. */
export const digitsOf = (key: Uint8Array, transcript: PairTranscript) =>
  String(
    Buffer.from(proofOf(key, "digits", transcript), "base64url").readUInt32BE(0) % 10_000,
  ).padStart(4, "0");

/** Names one pairing by the secret that only its two ends took from their connection. */
export const attemptOf = (secret: Uint8Array) =>
  NodeCrypto.createHash("sha256").update("fox-pair attempt").update(secret).digest("base64url");
export const makeNonce = () => NodeCrypto.randomBytes(16).toString("base64url");
