// oxlint-disable-next-line effecttsgo/node-builtin-import -- Node's TLS takes only Node's own streams.
import * as NodeStream from "node:stream";

import type { ByteStream } from "./streams.ts";

/** For bytes that were written before the owner let go, when the other device takes them slowly. */
const LINGER_MS = 30_000;

/**
 * A stream for Node's TLS to run over. Node drops what TLS has decrypted and nobody has read yet as
 * soon as the stream below closes, without an error. So this one ends but never closes by itself:
 * its owner destroys it when the TLS socket has closed. A stream that breaks off gives an error.
 */
export const nodeStreamOf = (stream: ByteStream): NodeStream.Duplex => {
  const reader = stream.readable.getReader();
  const writer = stream.writable.getWriter();
  let broken = false;
  let closing: Promise<void> | undefined;
  /** When the other device has ended and left, what it sent still counts and the rest has no reader. */
  const settle = (work: Promise<void>, done: (error?: Error | null) => void) =>
    work.then(
      () => done(),
      (error: Error) => setImmediate(() => done(broken ? error : null)),
    );
  const duplex = new NodeStream.Duplex({
    autoDestroy: false,
    read: () => {
      reader.read().then(
        ({ value }) => duplex.push(value ?? null),
        () => undefined,
      );
    },
    write: (chunk: Buffer, _encoding, done) => void settle(writer.write(chunk), done),
    final: (done) => {
      closing = writer.close();
      void settle(closing, done);
    },
    destroy: (error, done) => {
      const close = () => {
        clearTimeout(timer);
        stream.close();
        done(error);
      };
      // oxlint-disable-next-line effecttsgo/global-timers -- Runs in Node's stream, outside Effect.
      const timer = setTimeout(close, LINGER_MS);
      if (error !== null || closing === undefined) close();
      else closing.then(close, close);
    },
  });
  writer.closed.catch(() => undefined);
  reader.closed.catch((error: Error) => {
    broken = true;
    duplex.destroy(error);
  });
  return duplex;
};
