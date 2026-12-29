// oxlint-disable-next-line effecttsgo/node-builtin-import -- Effect Crypto has no key pairs or X.509.
import * as NodeCrypto from "node:crypto";

/** This computer's key and the certificate that shows it. Only `fingerprint` may leave. */
export interface PairIdentity {
  readonly key: string;
  readonly certificate: string;
  readonly fingerprint: string;
  readonly keyHash: string;
  /** An uncompressed point. */
  readonly publicKey: Uint8Array;
}

/** The identity of a certificate: a hash of all of it, so any change makes another computer. */
export const fingerprintOf = (certificate: Uint8Array) =>
  NodeCrypto.createHash("sha256").update(certificate).digest("base64url");

/** The name of the key alone, given as an uncompressed point. */
export const keyHashOf = (publicKey: Uint8Array) =>
  NodeCrypto.createHash("sha256").update(publicKey).digest("base64url");

/** Lower case and short enough for a file name or a host name. */
export const pairName = (fingerprint: string) =>
  Buffer.from(fingerprint, "base64url").toString("hex").slice(0, 40);

export const identityOf = (key: string, certificate: string): PairIdentity => {
  const { raw, publicKey } = new NodeCrypto.X509Certificate(certificate);
  const { x = "", y = "" } = publicKey.export({ format: "jwk" });
  const point = Buffer.concat([
    Buffer.from([4]),
    Buffer.from(x, "base64url"),
    Buffer.from(y, "base64url"),
  ]);
  return {
    key,
    certificate,
    fingerprint: fingerprintOf(raw),
    keyHash: keyHashOf(point),
    publicKey: new Uint8Array(point),
  };
};

/** ECDSA with SHA-256 as the raw 64 bytes, not DER. */
export const signRaw = ({ key }: PairIdentity, data: Uint8Array) =>
  new Uint8Array(NodeCrypto.sign("sha256", data, { key, dsaEncoding: "ieee-p1363" }));

const SEQUENCE = 0x30;
const SET = 0x31;
const INTEGER = 0x02;
const BIT_STRING = 0x03;
const OBJECT_ID = 0x06;
const UTF8 = 0x0c;
const UTC_TIME = 0x17;
const GENERALIZED_TIME = 0x18;
const EXPLICIT_VERSION = 0xa0;

const encode = (tag: number, ...parts: ReadonlyArray<Uint8Array>) => {
  const body = Buffer.concat(parts);
  const length =
    body.length < 0x80
      ? [body.length]
      : body.length < 0x100
        ? [0x81, body.length]
        : [0x82, body.length >> 8, body.length & 0xff];
  return Buffer.concat([Buffer.from([tag, ...length]), body]);
};

const ECDSA_WITH_SHA256 = encode(
  SEQUENCE,
  encode(OBJECT_ID, Buffer.from("2a8648ce3d040302", "hex")),
);
const COMMON_NAME = Buffer.from("550403", "hex");

/**
 * A new key with a self-signed certificate. Node reads X.509 but cannot write it. Both sides pin
 * the whole certificate, so its name and dates mean nothing.
 */
export const makeCertificate = (): PairIdentity => {
  const { publicKey, privateKey } = NodeCrypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  const name = encode(
    SEQUENCE,
    encode(SET, encode(SEQUENCE, encode(OBJECT_ID, COMMON_NAME), encode(UTF8, Buffer.from("fox")))),
  );
  const serial = NodeCrypto.randomBytes(16);
  serial[0] = (serial[0]! & 0x7f) | 0x01;
  const body = encode(
    SEQUENCE,
    encode(EXPLICIT_VERSION, encode(INTEGER, Buffer.from([2]))),
    encode(INTEGER, serial),
    ECDSA_WITH_SHA256,
    name,
    encode(
      SEQUENCE,
      encode(UTC_TIME, Buffer.from("200101000000Z")),
      encode(GENERALIZED_TIME, Buffer.from("20991231235959Z")),
    ),
    name,
    publicKey.export({ type: "spki", format: "der" }),
  );
  const certificate = encode(
    SEQUENCE,
    body,
    ECDSA_WITH_SHA256,
    encode(BIT_STRING, Buffer.from([0]), NodeCrypto.sign("sha256", body, privateKey)),
  );
  return identityOf(
    privateKey.export({ type: "pkcs8", format: "pem" }) as string,
    new NodeCrypto.X509Certificate(certificate).toString(),
  );
};
