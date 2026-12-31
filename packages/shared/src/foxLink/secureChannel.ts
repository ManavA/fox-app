import { hkdf } from "@noble/hashes/hkdf";
import { sha256 } from "@noble/hashes/sha2";

import type { ByteStream, LinkIdentity } from "./client.ts";
import { linkKeyId } from "./protocol.ts";

/**
 * What a browser runs inside the relay, since it cannot run TLS over a stream itself. Both sides
 * send a fresh P-256 key, mix the secret they share into the key agreement, and sign everything
 * said so far with their device key. A wrong secret, another key or a changed byte ends it.
 */
const PROTOCOL = "fox-link/1 browser channel";
const HELLO_BYTES = 1 + 65 + 65;
const TAG_BYTES = 16;
const LENGTH_BYTES = 4;
export const CHANNEL_MAX_FRAME_BYTES = 64 * 1024;
/** Says which of several secrets the browser holds. It tells the relay nothing of use. */
export const CHANNEL_HINT_BYTES = 8;
const HANDSHAKE_MS = 15_000;
const VERSION = 1;
const DATA = 0;
const END = 1;

export type ChannelRole = "browser" | "computer";

// oxlint-disable-next-line effecttsgo/extends-native-error -- Runs in browsers, outside Effect.
export class ChannelError extends Error {}

const utf8 = (text: string) => new TextEncoder().encode(text);
const joined = (...parts: ReadonlyArray<Uint8Array>) => {
  const bytes = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let at = 0;
  for (const part of parts) {
    bytes.set(part, at);
    at += part.length;
  }
  return bytes;
};

/** Reads exact lengths from a stream whose pieces arrive cut anywhere. */
const exactReader = (readable: ReadableStream<Uint8Array>) => {
  const reader = readable.getReader();
  let held: Uint8Array<ArrayBufferLike> = new Uint8Array();
  return async (length: number) => {
    const parts = [held];
    let size = held.length;
    while (size < length) {
      const { value, done } = await reader.read();
      if (done || value === undefined) throw new ChannelError("The connection ended early.");
      parts.push(value);
      size += value.length;
    }
    const all = joined(...parts);
    held = all.subarray(length);
    return all.slice(0, length);
  };
};

const nonceOf = (count: number) => {
  const nonce = new Uint8Array(12);
  new DataView(nonce.buffer).setBigUint64(4, BigInt(count));
  return nonce;
};

export interface SecureChannel {
  /** The other side's proven public key. */
  readonly peerKey: Uint8Array;
  readonly send: (bytes: Uint8Array) => Promise<void>;
  /** Null once the other side has said that it is done. */
  readonly receive: () => Promise<Uint8Array<ArrayBuffer> | null>;
  /** Says that nothing more follows. The other direction goes on. */
  readonly end: () => Promise<void>;
  readonly close: () => void;
}

const handshake = async (input: {
  readonly stream: ByteStream;
  readonly role: ChannelRole;
  readonly identity: LinkIdentity;
  /** 32 bytes that only these two have. The computer may look them up by the browser's hint. */
  readonly secret: Uint8Array | ((hint: Uint8Array) => Uint8Array | undefined);
  /** From the browser, for a computer that looks the secret up. */
  readonly hint?: Uint8Array;
  /** The hash of the key the other side must have; null while only the secret is known. */
  readonly peer: string | null;
}): Promise<SecureChannel> => {
  const { stream, role, identity, hint } = input;
  if (typeof input.secret !== "function" && input.secret.length !== 32) {
    throw new ChannelError("The secret has the wrong length.");
  }
  const read = exactReader(stream.readable);
  const writer = stream.writable.getWriter();
  const ephemeral = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, [
    "deriveBits",
  ]);
  const ownHello = joined(
    new Uint8Array([VERSION]),
    new Uint8Array(await crypto.subtle.exportKey("raw", ephemeral.publicKey)),
    identity.publicKey,
  );
  const greeted = writer.write(hint === undefined ? ownHello : joined(hint, ownHello));
  greeted.catch(() => undefined);
  const secret =
    typeof input.secret === "function"
      ? input.secret(await read(CHANNEL_HINT_BYTES))
      : input.secret;
  if (secret === undefined) throw new ChannelError("Nothing here has that secret.");
  const peerHello = await read(HELLO_BYTES);
  if (peerHello[0] !== VERSION) throw new ChannelError("The other side speaks another version.");
  const peerKey = peerHello.slice(66);
  if (input.peer !== null && linkKeyId(peerKey) !== input.peer) {
    throw new ChannelError("Another device answered.");
  }
  const agreed = new Uint8Array(
    await crypto.subtle.deriveBits(
      {
        name: "ECDH",
        public: await crypto.subtle.importKey(
          "raw",
          peerHello.slice(1, 66),
          { name: "ECDH", namedCurve: "P-256" },
          false,
          [],
        ),
      },
      ephemeral.privateKey,
      256,
    ),
  );
  const [browserHello, computerHello] =
    role === "browser" ? [ownHello, peerHello] : [peerHello, ownHello];
  const transcript = sha256(joined(utf8(PROTOCOL), browserHello, computerHello));
  const keyFor = (sender: ChannelRole, use: "encrypt" | "decrypt") =>
    crypto.subtle.importKey(
      "raw",
      hkdf(sha256, joined(agreed, secret), transcript, `${PROTOCOL} ${sender}`, 32).slice(),
      "AES-GCM",
      false,
      [use],
    );
  const other: ChannelRole = role === "browser" ? "computer" : "browser";
  const sealKey = await keyFor(role, "encrypt");
  const openKey = await keyFor(other, "decrypt");
  let sent = 0;
  let received = 0;
  let lastWrite: Promise<void> = greeted;

  const sendFrame = (type: number, bytes: Uint8Array) => {
    const nonce = nonceOf(sent++);
    const plain = joined(new Uint8Array([type]), bytes);
    const write = async () => {
      const length = new Uint8Array(LENGTH_BYTES);
      new DataView(length.buffer).setUint32(0, plain.length + TAG_BYTES);
      const sealed = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv: nonce, additionalData: length },
        sealKey,
        plain,
      );
      await writer.write(joined(length, new Uint8Array(sealed)));
    };
    lastWrite = lastWrite.then(write);
    lastWrite.catch(() => undefined);
    return lastWrite;
  };
  const readFrame = async () => {
    const length = await read(LENGTH_BYTES);
    const size = new DataView(length.buffer).getUint32(0);
    if (size <= TAG_BYTES || size > CHANNEL_MAX_FRAME_BYTES + 1 + TAG_BYTES) {
      throw new ChannelError("A message has a wrong length.");
    }
    const sealed = await read(size);
    try {
      return new Uint8Array(
        await crypto.subtle.decrypt(
          { name: "AES-GCM", iv: nonceOf(received++), additionalData: length },
          openKey,
          sealed,
        ),
      );
    } catch {
      throw new ChannelError("A message could not be opened.");
    }
  };

  const signedBy = (signer: ChannelRole) => joined(utf8(`${PROTOCOL} ${signer} `), transcript);
  // Not awaited before reading: both sides speak at once, and a full stream would hold up both.
  const proving = sendFrame(DATA, await identity.sign(signedBy(role)));
  const proof = await readFrame();
  const known = await crypto.subtle.importKey(
    "raw",
    peerKey,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["verify"],
  );
  const proven =
    proof[0] === DATA &&
    (await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      known,
      proof.slice(1),
      signedBy(other),
    ));
  if (!proven) throw new ChannelError("The other side could not prove its key.");
  await proving;

  let over = false;
  /** Once a frame is lost or false, what follows would show a gap as if there were none. */
  let failure: unknown;
  return {
    peerKey,
    send: async (bytes) => {
      for (let at = 0; at < bytes.length; at += CHANNEL_MAX_FRAME_BYTES) {
        await sendFrame(DATA, bytes.subarray(at, at + CHANNEL_MAX_FRAME_BYTES));
      }
    },
    receive: async () => {
      if (over) return null;
      if (failure !== undefined) throw failure;
      const frame = await readFrame().catch((cause: unknown) => {
        failure = cause;
        stream.close();
        throw cause;
      });
      if (frame[0] === DATA) return frame.slice(1);
      over = true;
      return null;
    },
    end: () => sendFrame(END, new Uint8Array()),
    close: () => stream.close(),
  };
};

/** Closes the stream when the other side is not who it should be. */
export const secureChannel = async (
  input: Parameters<typeof handshake>[0],
): Promise<SecureChannel> => {
  // oxlint-disable-next-line effecttsgo/global-timers -- Runs in browsers, outside Effect.
  const late = setTimeout(() => input.stream.close(), HANDSHAKE_MS);
  try {
    return await handshake(input);
  } catch (cause) {
    input.stream.close();
    throw cause instanceof ChannelError ? cause : new ChannelError("The connection failed.");
  } finally {
    clearTimeout(late);
  }
};

/** A device key that the browser keeps and nobody can read out, not even this page. */
export const makeBrowserKey = () =>
  crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);

export const browserIdentity = async ({
  publicKey,
  privateKey,
}: Awaited<ReturnType<typeof makeBrowserKey>>): Promise<LinkIdentity> => ({
  publicKey: new Uint8Array(await crypto.subtle.exportKey("raw", publicKey)),
  sign: async (data) =>
    new Uint8Array(
      await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, privateKey, data.slice()),
    ),
});
