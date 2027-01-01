import { LINK_MAX_MESSAGE_BYTES, LINK_RATE, type LinkRate } from "./protocol.ts";

/** Many byte streams over one connection, so that two devices need only one to the relay. */
export interface ByteStream {
  readonly readable: ReadableStream<Uint8Array>;
  readonly writable: WritableStream<Uint8Array>;
  /** Ends both directions at once. */
  readonly close: () => void;
}

/** Why a stream broke off. `unsentBytes` were taken from the writer and never went out. */
// oxlint-disable-next-line effecttsgo/extends-native-error -- Web Streams hand it on outside Effect.
export class StreamError extends Error {
  readonly unsentBytes: number;
  constructor(message: string, unsentBytes: number) {
    super(message);
    this.unsentBytes = unsentBytes;
  }
}

const OPEN = 1;
const ACCEPT = 2;
const DATA = 3;
const CREDIT = 4;
const END = 5;
const RESET = 6;
/** Asks the other end for a sign of life. They belong to no stream. */
const PROBE = 7;
const ALIVE = 8;

const HEADER_BYTES = 5;
const CHUNK_BYTES = LINK_MAX_MESSAGE_BYTES - 16;
/** What may be under way in one stream unread. The relay holds it in memory, so it stays small. */
const WINDOW_BYTES = 512 * 1024;
const MAX_STREAMS = 32;
/** With streams open, so many of these without a word from the other end are worth a question. */
const LISTEN_MS = 20_000;
const QUIET_TURNS = 3;
/** TLS writes 16 KiB at a time. Waiting this long joins them, and each message costs the same. */
const GATHER_MS = 3;
/** Of what the relay allows; credit and other small frames are not counted here. */
const RATE_SHARE = 0.75;

export interface StreamClock {
  readonly now: () => number;
  readonly after: (milliseconds: number, run: () => void) => () => void;
}

/** Keeps one connection below the relay's limits. */
class Pace {
  readonly #clock: StreamClock;
  #messages = LINK_RATE.messagesAtOnce * RATE_SHARE;
  #bytes = LINK_RATE.bytesAtOnce * RATE_SHARE;
  #at: number;
  rate = LINK_RATE;

  constructor(clock: StreamClock) {
    this.#clock = clock;
    this.#at = clock.now();
  }

  async take(size: number) {
    const now = this.#clock.now();
    const seconds = Math.max(0, now - this.#at) / 1_000;
    const { messagesAtOnce, messagesPerSecond, bytesAtOnce, bytesPerSecond } = this.rate;
    this.#at = now;
    this.#messages =
      Math.min(messagesAtOnce, this.#messages / RATE_SHARE + seconds * messagesPerSecond) *
        RATE_SHARE -
      1;
    this.#bytes =
      Math.min(bytesAtOnce, this.#bytes / RATE_SHARE + seconds * bytesPerSecond) * RATE_SHARE -
      size;
    const wait = Math.max(
      -this.#messages / (messagesPerSecond * RATE_SHARE),
      -this.#bytes / (bytesPerSecond * RATE_SHARE),
    );
    if (wait > 0) {
      await new Promise<void>((resolve) => void this.#clock.after(wait * 1_000, resolve));
    }
  }
}

const frame = (type: number, id: number, body: Uint8Array = new Uint8Array()) => {
  const bytes = new Uint8Array(HEADER_BYTES + body.length);
  bytes[0] = type;
  new DataView(bytes.buffer).setUint32(1, id);
  bytes.set(body, HEADER_BYTES);
  return bytes;
};
const creditFrame = (id: number, amount: number) => {
  const body = new Uint8Array(4);
  new DataView(body.buffer).setUint32(0, amount);
  return frame(CREDIT, id, body);
};

class Lane implements ByteStream {
  readonly readable: ReadableStream<Uint8Array>;
  readonly writable: WritableStream<Uint8Array>;
  readonly accepted: Promise<void>;
  readonly #id: number;
  readonly #send: (frame: Uint8Array) => void;
  readonly #forget: () => void;
  #reader!: ReadableStreamDefaultController<Uint8Array>;
  #writer!: WritableStreamDefaultController;
  #settle!: { readonly resolve: () => void; readonly reject: (error: Error) => void };
  #credit = WINDOW_BYTES;
  #moreCredit: (() => void) | undefined;
  /** Received and not yet read. */
  #unread: Array<Uint8Array> = [];
  #room = WINDOW_BYTES;
  #owed = 0;
  #wanted: (() => void) | undefined;
  #readDone = false;
  #writeDone = false;
  #over = false;
  #failure: Error | undefined;
  readonly #clock: StreamClock;
  readonly #pace: Pace;
  #gathered: Array<Uint8Array> = [];
  #gatheredBytes = 0;
  /** With those that wait for their turn. */
  #unsentBytes = 0;
  #sending: Promise<void> | undefined;
  #cancelGather: (() => void) | undefined;

  constructor(
    id: number,
    send: (frame: Uint8Array) => void,
    forget: () => void,
    clock: StreamClock,
    pace: Pace,
  ) {
    this.#id = id;
    this.#clock = clock;
    this.#pace = pace;
    this.#send = send;
    this.#forget = forget;
    this.accepted = new Promise((resolve, reject) => {
      this.#settle = { resolve, reject };
    });
    // A stream the other side opened has nobody waiting here.
    this.accepted.catch(() => undefined);
    this.readable = new ReadableStream<Uint8Array>(
      {
        start: (controller) => void (this.#reader = controller),
        pull: () => this.#pull(),
        cancel: () => this.close(),
      },
      { highWaterMark: 0 },
    );
    this.writable = new WritableStream<Uint8Array>({
      start: (controller) => void (this.#writer = controller),
      write: (chunk) => this.#write(chunk),
      close: async () => {
        // What was taken out to be sent may still wait for its turn.
        while ((this.#gatheredBytes > 0 || this.#sending !== undefined) && !this.#over) {
          await this.#sendGathered();
        }
        if (this.#over) throw this.#failure;
        this.#send(frame(END, id));
        this.#writeDone = true;
        this.#finish();
      },
      abort: () => this.close(),
    });
  }

  close() {
    this.reset();
    this.#stopReading(new Error("The stream was closed."));
  }

  /** Like `close`, but what the other device sent and ended stays readable. */
  reset() {
    if (this.#over) return;
    this.#send(frame(RESET, this.#id));
    this.fail("The stream was closed.");
  }

  #stopReading(error: Error) {
    if (this.#readerClosed) return;
    this.#readerClosed = true;
    this.#unread = [];
    this.#reader.error(error);
    if (this.#over) this.#forget();
  }

  /** What the other device sent and ended is complete, so it can still be read afterwards. */
  fail(message: string) {
    if (this.#over) return;
    this.#over = true;
    const error = new StreamError(message, this.#unsentBytes);
    this.#failure = error;
    this.#settle.reject(error);
    if (!this.#readDone) this.#stopReading(error);
    this.#cancelGather?.();
    this.#gathered = [];
    this.#gatheredBytes = 0;
    if (!this.#writeDone) this.#writer.error(error);
    this.#moreCredit?.();
    this.#wanted?.();
    if (this.#readerClosed) this.#forget();
  }

  receive(type: number, body: Uint8Array) {
    if (this.#over) return;
    switch (type) {
      case ACCEPT:
        return this.#settle.resolve();
      case CREDIT:
        if (body.length !== 4) return this.close();
        this.#credit += new DataView(body.buffer, body.byteOffset).getUint32(0);
        return this.#moreCredit?.();
      case DATA:
        this.#room -= body.length;
        if (this.#room < 0 || this.#readDone) return this.close();
        this.#unread.push(body);
        return this.#wanted?.();
      case END:
        this.#readDone = true;
        this.#wanted?.();
        if (this.#unread.length === 0) this.#endReading();
        return;
      case RESET:
        return this.fail("The other device closed the stream.");
    }
  }

  async #pull() {
    if (this.#unread.length === 0 && !this.#readDone && !this.#over) {
      await new Promise<void>((resolve) => (this.#wanted = resolve));
      this.#wanted = undefined;
    }
    const chunk = this.#unread.shift();
    if (chunk === undefined) return;
    this.#reader.enqueue(chunk);
    this.#owed += chunk.length;
    if (this.#owed >= WINDOW_BYTES / 2 && !this.#readDone) {
      this.#room += this.#owed;
      this.#send(creditFrame(this.#id, this.#owed));
      this.#owed = 0;
    }
    if (this.#readDone && this.#unread.length === 0) this.#endReading();
  }

  #readerClosed = false;
  #endReading() {
    if (this.#readerClosed) return;
    this.#readerClosed = true;
    this.#reader.close();
    if (this.#over) this.#forget();
    else this.#finish();
  }

  async #write(chunk: Uint8Array) {
    for (let from = 0; from < chunk.length;) {
      while (this.#credit <= 0 && !this.#over) {
        await new Promise<void>((resolve) => (this.#moreCredit = resolve));
        this.#moreCredit = undefined;
      }
      if (this.#over) throw this.#failure;
      const size = Math.min(chunk.length - from, this.#credit, CHUNK_BYTES);
      this.#credit -= size;
      this.#gathered.push(chunk.slice(from, from + size));
      this.#gatheredBytes += size;
      this.#unsentBytes += size;
      from += size;
      if (this.#gatheredBytes >= CHUNK_BYTES) void this.#sendGathered();
      else {
        this.#cancelGather ??= this.#clock.after(GATHER_MS, () => void this.#sendGathered());
      }
    }
  }

  #sendGathered() {
    this.#cancelGather?.();
    this.#cancelGather = undefined;
    this.#sending ??= this.#drain().finally(() => (this.#sending = undefined));
    return this.#sending;
  }

  async #drain() {
    while (this.#gatheredBytes > 0) {
      const body = new Uint8Array(Math.min(this.#gatheredBytes, CHUNK_BYTES));
      for (let filled = 0; filled < body.length;) {
        const next = this.#gathered.shift()!;
        const part = next.subarray(0, body.length - filled);
        body.set(part, filled);
        filled += part.length;
        if (part.length < next.length) this.#gathered.unshift(next.subarray(part.length));
      }
      this.#gatheredBytes -= body.length;
      await this.#pace.take(body.length);
      if (this.#over) return;
      this.#send(frame(DATA, this.#id, body));
      this.#unsentBytes -= body.length;
    }
  }

  #finish() {
    if (!this.#readerClosed || !this.#writeDone || this.#over) return;
    this.#over = true;
    this.#forget();
  }
}

/** One end of the connection. The two ends must be given different `side`s. */
export class Streams {
  readonly #lanes = new Map<number, Lane>();
  readonly #send: (frame: Uint8Array) => void;
  readonly #onStream: ((stream: ByteStream) => void) | undefined;
  readonly #clock: StreamClock;
  readonly #pace: Pace;
  #next: number;
  #heard = false;
  #watching = false;

  /**
   * One for each connection to the relay, however often the other device comes back to it: the relay
   * counts by connection. `start` is random, so that a message late from before a reconnect finds no
   * stream of its number.
   */
  constructor(input: {
    readonly side: 0 | 1;
    readonly start: number;
    readonly send: (frame: Uint8Array) => void;
    readonly onStream: ((stream: ByteStream) => void) | undefined;
    readonly clock: StreamClock;
  }) {
    this.#clock = input.clock;
    this.#pace = new Pace(input.clock);
    this.#send = input.send;
    this.#onStream = input.onStream;
    this.#next = ((input.start >>> 2) << 1) | input.side;
  }

  open() {
    if (this.#lanes.size >= MAX_STREAMS) throw new Error("Too many streams are open.");
    const id = this.#next;
    this.#next = (this.#next + 2) % 2 ** 32;
    const lane = this.#add(id);
    this.#send(frame(OPEN, id));
    return lane;
  }

  receive(message: Uint8Array) {
    if (message.length < HEADER_BYTES) return;
    this.#heard = true;
    const type = message[0]!;
    const id = new DataView(message.buffer, message.byteOffset).getUint32(1);
    if (type === PROBE) return this.#send(frame(ALIVE, 0));
    if (type === ALIVE) return;
    const lane = this.#lanes.get(id);
    if (lane !== undefined && type !== OPEN) {
      return lane.receive(type, message.subarray(HEADER_BYTES));
    }
    if (type !== OPEN) {
      if (type !== RESET) this.#send(frame(RESET, id));
      return;
    }
    const wrongSide = (id & 1) === (this.#next & 1);
    if (lane || wrongSide || this.#onStream === undefined || this.#lanes.size >= MAX_STREAMS) {
      return this.#send(frame(RESET, id));
    }
    const added = this.#add(id);
    this.#send(frame(ACCEPT, id));
    this.#onStream(added);
  }

  /** What the relay lets this connection send. */
  slowTo(rate: LinkRate) {
    this.#pace.rate = rate;
  }

  failAll(message: string) {
    for (const lane of this.#lanes.values()) lane.fail(message);
  }

  #add(id: number) {
    const lane = new Lane(id, this.#send, () => this.#lanes.delete(id), this.#clock, this.#pace);
    this.#lanes.set(id, lane);
    if (!this.#watching) {
      this.#watching = true;
      this.#watch(0);
    }
    return lane;
  }

  /**
   * A device that sleeps keeps its connection for a long time, but its streams are dead. This counts
   * turns and never reads the clock, which people and computers set back.
   */
  #watch(quietTurns: number) {
    this.#heard = false;
    this.#clock.after(LISTEN_MS, () => {
      const quiet = this.#heard ? 0 : quietTurns + 1;
      if (quiet > QUIET_TURNS) for (const lane of this.#lanes.values()) lane.reset();
      if (this.#lanes.size === 0) {
        this.#watching = false;
        return;
      }
      if (quiet === QUIET_TURNS) this.#send(frame(PROBE, 0));
      this.#watch(quiet);
    });
  }
}
