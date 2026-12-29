// oxlint-disable-next-line effecttsgo/node-builtin-import -- Test keys and certificates.
import * as NodeCrypto from "node:crypto";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Test helper outside Effect.
import type * as NodeStream from "node:stream";
import * as NodeTls from "node:tls";
import {
  encodeLinkClaim,
  linkKeyId,
  linkPairSecrets,
  linkSigningInput,
  toBase64Url,
  type LinkClaim,
} from "@t3tools/shared/foxLink/protocol";
import type { ByteStream, LinkIdentity, LinkPlatform } from "@t3tools/shared/foxLink/client";
import { nodeStreamOf } from "@t3tools/shared/foxLink/nodeStream";
import * as NodeWs from "ws";

const der = (tag: number, ...parts: ReadonlyArray<Uint8Array>) => {
  const body = Buffer.concat(parts);
  const length = body.length < 0x80 ? [body.length] : [0x82, body.length >> 8, body.length & 0xff];
  return Buffer.concat([Buffer.from([tag, ...length]), body]);
};

export interface Device {
  readonly identity: LinkIdentity;
  readonly keyId: string;
  readonly tls: { readonly key: string; readonly cert: string };
  readonly certificate: Buffer;
}

/** A device's key, and the self-signed certificate that shows it in TLS. */
export const makeDevice = (): Device => {
  const { publicKey, privateKey } = NodeCrypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  const spki = publicKey.export({ type: "spki", format: "der" });
  const algorithm = der(0x30, der(0x06, Buffer.from("2a8648ce3d040302", "hex")));
  const name = der(
    0x30,
    der(0x31, der(0x30, der(0x06, Buffer.from("550403", "hex")), der(0x0c, Buffer.from("fox")))),
  );
  const dates = [
    der(0x17, Buffer.from("200101000000Z")),
    der(0x18, Buffer.from("20991231235959Z")),
  ];
  const version = der(0xa0, der(0x02, Buffer.from([2])));
  const serial = der(0x02, Buffer.from([1]));
  const body = der(0x30, version, serial, algorithm, name, der(0x30, ...dates), name, spki);
  const signature = NodeCrypto.sign("sha256", body, privateKey);
  const certificate = der(0x30, body, algorithm, der(0x03, Buffer.from([0]), signature));
  const point = new Uint8Array(spki.subarray(-65));
  return {
    identity: {
      publicKey: point,
      sign: async (data) =>
        NodeCrypto.sign("sha256", data, { key: privateKey, dsaEncoding: "ieee-p1363" }),
    },
    keyId: linkKeyId(point),
    tls: {
      key: privateKey.export({ type: "pkcs8", format: "pem" }) as string,
      cert: new NodeCrypto.X509Certificate(certificate).toString(),
    },
    certificate,
  };
};

export const makePair = () => {
  const [computer, phone] = [makeDevice(), makeDevice()];
  const secrets = linkPairSecrets(NodeCrypto.randomBytes(32));
  return {
    computer,
    phone,
    secrets,
    computerRoom: { peer: phone.keyId, salt: secrets.salt },
    phoneRoom: { peer: computer.keyId, salt: secrets.salt },
  };
};

export const signedClaim = async (
  device: Device,
  claim: Omit<LinkClaim, "key" | "nonce"> & { readonly nonce?: string },
) => {
  const payload = encodeLinkClaim({
    nonce: toBase64Url(NodeCrypto.randomBytes(16)),
    ...claim,
    key: toBase64Url(device.identity.publicKey),
  });
  return `${payload}.${toBase64Url(await device.identity.sign(linkSigningInput(payload)))}`;
};

/** What the relay gets to see of a device, message by message. */
export const nodePlatform = (seen: Array<Buffer | string> = []): LinkPlatform => ({
  socket: (url, protocols) => {
    const socket = new NodeWs.WebSocket(url, protocols);
    const send = socket.send.bind(socket);
    socket.send = ((data: Buffer | string) => {
      seen.push(typeof data === "string" ? data : Buffer.from(data));
      send(data);
    }) as typeof socket.send;
    return socket as unknown as ReturnType<LinkPlatform["socket"]>;
  },
  post: async (url, { authorization, body }) => {
    // oxlint-disable-next-line effecttsgo/global-fetch -- Talks to the local Worker.
    const response = await fetch(url, { method: "POST", headers: { authorization }, body });
    return { status: response.status, text: await response.text() };
  },
  // oxlint-disable-next-line effecttsgo/global-date -- The local Worker runs on the real clock.
  now: () => Date.now(),
  after: (milliseconds, run) => {
    // oxlint-disable-next-line effecttsgo/global-timers -- The local Worker runs on the real clock.
    const timer = setTimeout(run, milliseconds);
    return () => clearTimeout(timer);
  },
  random: (length) => new Uint8Array(NodeCrypto.randomBytes(length)),
});

const checked = (socket: NodeTls.TLSSocket, event: string, expected: Device) =>
  new Promise<NodeTls.TLSSocket>((resolve, reject) => {
    socket.once("error", reject);
    socket.once("close", () => reject(new Error("closed")));
    socket.once(event, () => {
      const { raw } = socket.getPeerCertificate();
      if (raw?.equals(expected.certificate)) return resolve(socket);
      socket.destroy();
      reject(new Error("another key"));
    });
  });

const tlsOptions = ({ tls }: Device) =>
  ({ ...tls, minVersion: "TLSv1.3", rejectUnauthorized: false }) as const;

/** Node's TLS does not close a stream below it that is no socket. */
const closing = (socket: NodeTls.TLSSocket, below: NodeStream.Duplex) => {
  socket.once("close", () => below.destroy());
  return socket;
};

/** TLS as the pairing does it: both sides show a certificate, and each accepts only the one it knows. */
export const dialTls = (stream: ByteStream, own: Device, expected: Device) => {
  const below = nodeStreamOf(stream);
  const socket = NodeTls.connect({ ...tlsOptions(own), socket: below });
  return checked(closing(socket, below), "secureConnect", expected);
};
export const answerTls = (stream: ByteStream, own: Device, expected: Device) => {
  const below = nodeStreamOf(stream);
  const socket = new NodeTls.TLSSocket(below, {
    ...tlsOptions(own),
    isServer: true,
    requestCert: true,
  });
  return checked(closing(socket, below), "secure", expected);
};
