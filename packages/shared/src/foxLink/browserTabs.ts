import { LinkError, type ByteStream, type RelayLine } from "./client.ts";
import { toBase64Url } from "./protocol.ts";
import type { StreamClock } from "./streams.ts";

export interface LinkWay {
  readonly open: () => Promise<ByteStream>;
  /** The network is back or the page was opened. */
  readonly retryNow: () => void;
  readonly stop: () => void;
}

/** After the relay sent this browser away, so that a page that keeps asking does not use up a day. */
const REST_MS = 60_000;

/** A connection of this tab alone. It connects when first used. */
export class OwnWay implements LinkWay {
  readonly #start: () => RelayLine;
  readonly #now: () => number;
  #line: RelayLine | undefined;
  #startedAt = 0;

  constructor(start: () => RelayLine, now: () => number) {
    this.#start = start;
    this.#now = now;
  }

  async open() {
    const { state } = this.#line ?? {};
    const rests = Math.abs(this.#now() - this.#startedAt) < REST_MS;
    if (state === undefined || (state.at === "over" && state.why !== "ended" && !rests)) {
      this.#startedAt = this.#now();
      this.#line = this.#start();
    }
    return this.#line!.open();
  }
  retryNow() {
    this.#line?.retryNow();
  }
  stop() {
    this.#line?.stop();
    this.#line = undefined;
  }
}

interface TabChannel {
  addEventListener(type: "message", listen: (event: { readonly data: unknown }) => void): void;
  postMessage(message: unknown): void;
  close(): void;
}

interface HoldOptions {
  readonly steal?: boolean;
  readonly signal?: AbortSignal;
}

/** The parts of a browser that its tabs share. The server compiles this too, without browser types. */
export interface TabPlatform {
  readonly locks: {
    request(name: string, held: () => unknown): Promise<unknown>;
    request(name: string, options: HoldOptions, held: () => unknown): Promise<unknown>;
  };
  readonly channel: (name: string) => TabChannel;
  readonly isVisible: () => boolean;
}

type TabMessage = { readonly from: string; readonly to?: string } & (
  | { readonly do: "leads" | "urge" }
  | { readonly do: "open" | "taken" | "opened" | "failed" | "end" | "close"; readonly id: string }
  | { readonly do: "data"; readonly id: string; readonly bytes: Uint8Array }
  | { readonly do: "read"; readonly id: string; readonly size: number }
);
type StreamMessage = Extract<TabMessage, { readonly id: string }>;
type Said = StreamMessage extends infer M
  ? M extends M
    ? Omit<M, "from" | "to" | "id">
    : never
  : never;

/** What one stream may have under way between two tabs unread. */
const WINDOW_BYTES = 256 * 1024;
/** A tab that runs says at once that it got a question. One that the system put to sleep does not. */
const TAKEN_WITHIN_MS = 1_500;
/** Longer than the line itself takes to give up. */
const OPENED_WITHIN_MS = 15_000;
/** Two tabs that are both slow must not take the connection from each other in turns. */
const STEAL_EVERY_MS = 10_000;

/** One end of a stream whose other end is in another tab. */
class TabStream implements ByteStream {
  readonly readable: ReadableStream<Uint8Array>;
  readonly writable: WritableStream<Uint8Array>;
  readonly #say: (message: Said) => void;
  readonly #forget: () => void;
  #reader!: ReadableStreamDefaultController<Uint8Array>;
  #writer!: WritableStreamDefaultController;
  readonly #unread: Array<Uint8Array> = [];
  #wanted: (() => void) | undefined;
  #credit = WINDOW_BYTES;
  #moreCredit: (() => void) | undefined;
  #gotEnd = false;
  #readDone = false;
  #writeDone = false;
  #over = false;

  constructor(say: (message: Said) => void, forget: () => void) {
    this.#say = say;
    this.#forget = forget;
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
      write: async (chunk) => {
        while (this.#credit <= 0 && !this.#over) {
          await new Promise<void>((resolve) => (this.#moreCredit = resolve));
        }
        if (this.#over) return;
        this.#credit -= chunk.length;
        // A copy, or the whole buffer that it is a part of would go along.
        this.#say({ do: "data", bytes: chunk.slice() });
      },
      close: () => {
        this.#say({ do: "end" });
        this.#writeDone = true;
        this.#finish();
      },
      abort: () => this.close(),
    });
  }

  receive(message: StreamMessage) {
    if (this.#over) return;
    switch (message.do) {
      case "data":
        this.#unread.push(message.bytes);
        return this.#wanted?.();
      case "read":
        this.#credit += message.size;
        return this.#moreCredit?.();
      case "end":
        this.#gotEnd = true;
        return this.#wanted?.();
      case "close":
        return this.fail("The other tab closed the stream.");
    }
  }

  close() {
    if (this.#over) return;
    this.#say({ do: "close" });
    this.fail("The stream was closed.");
  }

  fail(message: string) {
    if (this.#over) return;
    this.#over = true;
    const error = new Error(message);
    if (!this.#readDone) this.#reader.error(error);
    if (!this.#writeDone) this.#writer.error(error);
    this.#wanted?.();
    this.#moreCredit?.();
    this.#forget();
  }

  async #pull() {
    while (this.#unread.length === 0 && !this.#gotEnd && !this.#over) {
      await new Promise<void>((resolve) => (this.#wanted = resolve));
    }
    if (this.#over) return;
    const chunk = this.#unread.shift();
    if (chunk !== undefined) {
      this.#say({ do: "read", size: chunk.length });
      return this.#reader.enqueue(chunk);
    }
    this.#readDone = true;
    this.#reader.close();
    this.#finish();
  }

  #finish() {
    if (!this.#readDone || !this.#writeDone || this.#over) return;
    this.#over = true;
    this.#forget();
  }
}

/** Passes everything between a stream of the line and one to another tab, both ways. */
const join = (one: ByteStream, other: ByteStream) => {
  Promise.all([one.readable.pipeTo(other.writable), other.readable.pipeTo(one.writable)]).catch(
    () => {
      one.close();
      other.close();
    },
  );
};

interface Asked {
  readonly stream: TabStream;
  readonly leader: { id: string | null };
  readonly answer: (how: "taken" | "opened" | "failed") => void;
}

/**
 * The tabs of a browser have one key, and the relay keeps one connection for a key. So one tab
 * holds the connection and passes on the streams of the others. A web lock decides which; when that
 * tab closes, the next one has it. A phone puts tabs out of sight to sleep with the lock in their
 * hands, so a tab that somebody looks at takes it from one that does not answer.
 */
export class TabWay implements LinkWay {
  readonly #lock: string;
  readonly #tab: string;
  readonly #makeOwn: () => LinkWay;
  readonly #tabs: TabPlatform;
  readonly #clock: StreamClock;
  readonly #channel: TabChannel;
  readonly #over = new AbortController();
  /** Streams of this tab over another one. */
  readonly #asked = new Map<string, Asked>();
  /** Streams of other tabs over this one; null while the line opens them. */
  readonly #served = new Map<string, { readonly tab: string; stream: TabStream | null }>();
  readonly #guests = new Set<string>();
  #own: LinkWay | undefined;
  readonly #whenLeading = new Set<() => void>();
  #queue: AbortController | undefined;
  #stoleAt = -Infinity;
  #count = 0;

  constructor(
    name: string,
    makeOwn: () => LinkWay,
    tabs: TabPlatform,
    platform: StreamClock & { readonly random: (length: number) => Uint8Array },
  ) {
    this.#lock = `fox-link ${name}`;
    this.#tab = toBase64Url(platform.random(12));
    this.#makeOwn = makeOwn;
    this.#tabs = tabs;
    this.#clock = platform;
    this.#channel = tabs.channel(this.#lock);
    this.#channel.addEventListener("message", ({ data }) => this.#receive(data as TabMessage));
    // Shows the others that this tab is there. The browser lets go of it when the tab ends.
    void tabs.locks.request(`${this.#lock} ${this.#tab}`, () => this.#untilOver());
    this.#stand();
  }

  async open(): Promise<ByteStream> {
    if (this.#over.signal.aborted) throw new LinkError({ reason: "over" });
    if (this.#own !== undefined) return this.#own.open();
    const answer = await this.#ask();
    if (typeof answer === "object") return answer;
    if (answer === "asleep") {
      const since = Math.abs(this.#clock.now() - this.#stoleAt);
      if (!this.#tabs.isVisible() || since < STEAL_EVERY_MS) {
        throw new LinkError({ reason: "unreachable" });
      }
      this.#stoleAt = this.#clock.now();
      await this.#steal();
    }
    return this.#ownNow().open();
  }

  /** Asked for again after a wait, in which another tab may have taken it. */
  #ownNow(): LinkWay {
    if (this.#own === undefined) throw new LinkError({ reason: "unreachable" });
    return this.#own;
  }

  retryNow() {
    if (this.#own !== undefined) this.#own.retryNow();
    else this.#post({ do: "urge" });
  }

  stop() {
    if (this.#over.signal.aborted) return;
    this.#over.abort();
    this.#queue?.abort();
    this.#step();
    for (const { stream } of this.#asked.values()) stream.close();
    this.#channel.close();
  }

  #untilOver() {
    const { signal } = this.#over;
    return new Promise<void>((resolve) => {
      if (signal.aborted) return resolve();
      signal.addEventListener("abort", () => resolve(), { once: true });
    });
  }

  /** Waits in line for the connection. */
  #stand() {
    const queue = new AbortController();
    this.#queue = queue;
    this.#hold({ signal: queue.signal });
  }

  #hold(options: HoldOptions) {
    this.#tabs.locks
      .request(this.#lock, options, () => {
        this.#lead();
        return this.#untilOver();
      })
      .catch(() => {
        // Another tab took it, or this one stopped waiting in order to take it.
        if (this.#over.signal.aborted || (options.signal?.aborted ?? false)) return;
        this.#step();
        this.#stand();
      });
  }

  async #steal() {
    const leading = new Promise<void>((resolve) => void this.#whenLeading.add(resolve));
    this.#queue?.abort();
    this.#hold({ steal: true });
    await leading;
  }

  #lead() {
    if (this.#over.signal.aborted) return;
    this.#own = this.#makeOwn();
    for (const { stream } of this.#asked.values()) stream.fail("Another tab has the connection.");
    this.#post({ do: "leads" });
    for (const wake of this.#whenLeading) wake();
    this.#whenLeading.clear();
  }

  /** No longer the one with the connection. */
  #step() {
    this.#own?.stop();
    this.#own = undefined;
    for (const { stream } of this.#served.values()) stream?.close();
    this.#served.clear();
  }

  #post(message: Omit<TabMessage, "from"> & object) {
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- A channel stays on its origin and takes none.
    if (!this.#over.signal.aborted) this.#channel.postMessage({ from: this.#tab, ...message });
  }

  /** The stream; or that this tab leads by now; or that nobody answers. */
  async #ask(): Promise<ByteStream | "leads" | "asleep"> {
    const id = `${this.#tab} ${this.#count++}`;
    const leader = { id: null as string | null };
    let answered = (_: "taken" | "opened" | "failed" | "leads" | "late") => {};
    const next = (withinMs: number) => {
      const answer = new Promise<Parameters<typeof answered>[0]>((resolve) => (answered = resolve));
      const cancel = this.#clock.after(withinMs, () => answered("late"));
      return answer.finally(cancel);
    };
    const stream = new TabStream(
      (said) => this.#post({ ...said, id, to: leader.id ?? "" } as never),
      () => this.#asked.delete(id),
    );
    // Nobody may read or write it yet when it fails.
    const leads = () => answered("leads");
    this.#asked.set(id, { stream, leader, answer: (how) => answered(how) });
    this.#whenLeading.add(leads);
    try {
      const taken = next(TAKEN_WITHIN_MS);
      this.#post({ do: "open", id } as never);
      let answer = await taken;
      if (answer === "late") {
        stream.close();
        return "asleep";
      }
      if (answer === "taken") answer = await next(OPENED_WITHIN_MS);
      if (answer === "opened") return stream;
      stream.close();
      if (answer === "leads") return "leads";
      throw new LinkError({ reason: "unreachable" });
    } finally {
      this.#whenLeading.delete(leads);
    }
  }

  #receive(message: TabMessage) {
    if (message.to !== undefined && message.to !== this.#tab) return;
    switch (message.do) {
      case "leads":
        for (const [id, { stream, leader }] of this.#asked) {
          if (leader.id !== null) stream.fail("Another tab has the connection.");
          else this.#post({ do: "open", id } as never);
        }
        return;
      case "urge":
        return this.#own?.retryNow();
      case "open":
        return void this.#serve(message.from, message.id);
      case "taken":
      case "opened":
      case "failed": {
        const asked = this.#asked.get(message.id);
        if (asked === undefined) return;
        asked.leader.id = message.from;
        return asked.answer(message.do);
      }
      default: {
        const served = this.#served.get(message.id);
        if (served !== undefined && message.do === "close" && served.stream === null) {
          this.#served.delete(message.id);
        }
        (served?.stream ?? this.#asked.get(message.id)?.stream)?.receive(message);
      }
    }
  }

  async #serve(tab: string, id: string) {
    const own = this.#own;
    if (own === undefined) return;
    const say = (said: object) => this.#post({ ...said, id, to: tab } as never);
    const entry: { readonly tab: string; stream: TabStream | null } = { tab, stream: null };
    this.#served.set(id, entry);
    say({ do: "taken" });
    this.#watch(tab);
    try {
      const line = await own.open();
      if (this.#served.get(id) !== entry) return line.close();
      entry.stream = new TabStream(say, () => this.#served.delete(id));
      say({ do: "opened" });
      join(line, entry.stream);
    } catch {
      this.#served.delete(id);
      say({ do: "failed" });
    }
  }

  /** Closes what a tab had open when it ends without a word. */
  #watch(tab: string) {
    if (this.#guests.has(tab)) return;
    this.#guests.add(tab);
    const { signal } = this.#over;
    this.#tabs.locks
      .request(`${this.#lock} ${tab}`, { signal }, () => {
        this.#guests.delete(tab);
        for (const [id, served] of this.#served) {
          if (served.tab !== tab) continue;
          this.#served.delete(id);
          served.stream?.close();
        }
      })
      .catch(() => undefined);
  }
}
