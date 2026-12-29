// oxlint-disable-next-line effecttsgo/node-builtin-import -- Node's TLS takes only Node's own streams.
import * as NodeStream from "node:stream";
import type * as NodeTls from "node:tls";

import { StreamError, type ByteStream } from "./streams.ts";

/** For bytes that were written before the owner let go, when the other device takes them slowly. */
const LINGER_MS = 30_000;
const HANDSHAKE_MS = 15_000;
/** TLS says goodbye with this many bytes. Nobody misses them once the other device has left. */
const GOODBYE_BYTES = 24;

// oxlint-disable effecttsgo/global-timers -- Runs in Node's streams, outside Effect.

/**
 * When the other device has ended and left, or the line dropped after its end, what it sent is still
 * read to the end. Only then does the stream close, with an error if something written was lost.
 */
const bridge = (stream: ByteStream) => {
  const reader = stream.readable.getReader();
  const writer = stream.writable.getWriter();
  let closing: Promise<void> | undefined;
  let takenBytes = 0;
  let delivered = false;
  let left: { readonly error: Error | null } | undefined;
  const finish = () => {
    if (delivered && left !== undefined) duplex.destroy(left.error ?? undefined);
  };
  const duplex = new NodeStream.Duplex({
    autoDestroy: false,
    read: () => {
      reader.read().then(
        ({ value }) => duplex.push(value ?? null),
        () => undefined,
      );
    },
    // After a failure these never call back; `finish` or the broken reader destroys the stream.
    write: (chunk: Buffer, _encoding, done) => {
      takenBytes = chunk.length;
      writer.write(chunk).then(
        () => {
          takenBytes = 0;
          done();
        },
        () => undefined,
      );
    },
    final: (done) => {
      closing = writer.close();
      closing.then(
        () => done(),
        () => undefined,
      );
    },
    destroy: (error, done) => {
      const close = () => {
        clearTimeout(timer);
        stream.close();
        done(error);
      };
      const timer = setTimeout(close, LINGER_MS);
      if (error !== null || closing === undefined) close();
      else closing.then(close, close);
    },
  });
  reader.closed.catch((error: Error) => duplex.destroy(error));
  writer.closed.then(
    () => {
      left = { error: null };
      finish();
    },
    (error: Error) => {
      const unsent = error instanceof StreamError ? error.unsentBytes : 0;
      left = { error: Math.max(unsent, takenBytes) > GOODBYE_BYTES ? error : null };
      finish();
    },
  );
  return {
    duplex,
    onDelivered: () => {
      delivered = true;
      finish();
    },
  };
};

/** For a reader without TLS. TLS needs `tlsOver`, or it can lose the end of what it received. */
export const nodeStreamOf = (stream: ByteStream): NodeStream.Duplex => {
  const { duplex, onDelivered } = bridge(stream);
  return duplex.once("end", onDelivered);
};

/**
 * TLS over a stream. `make` gets the stream below and returns the TLS socket for either side. Node
 * drops what TLS has decrypted and nobody has read yet as soon as the stream below closes, so that
 * one stays until the TLS socket has given everything away. A handshake has 15 seconds.
 */
export const tlsOver = (
  stream: ByteStream,
  make: (below: NodeStream.Duplex) => NodeTls.TLSSocket,
): NodeTls.TLSSocket => {
  const { duplex, onDelivered } = bridge(stream);
  const socket = make(duplex);
  const deadline = setTimeout(
    () => socket.destroy(new Error("The TLS handshake did not finish.")),
    HANDSHAKE_MS,
  );
  socket.once("secure", () => clearTimeout(deadline));
  socket.once("end", onDelivered);
  socket.once("close", () => {
    clearTimeout(deadline);
    duplex.destroy();
  });
  return socket;
};
