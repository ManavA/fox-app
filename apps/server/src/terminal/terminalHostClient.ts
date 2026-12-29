// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- frames follow each other synchronously here; TerminalHostAdapter is the Effect side.
import * as NodeFSP from "node:fs/promises";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { type PtyExitEvent, PtyHostBusyError, type PtyProcess } from "@t3tools/shared/PtyAdapter";
import * as Schema from "effect/Schema";

/** Part of the socket's name; see docs/internals/20_terminal-host.md before raising it. */
export const TERMINAL_HOST_PROTOCOL = 1;

const isBusyError = Schema.is(PtyHostBusyError);
const CONTROL = 0;
const DATA = 1;
const HEADER_BYTES = 5;
const OUTPUT_HEADER_BYTES = 12;
/** More than the host ever sends at once: a screen, or what a server left with a terminal. */
const MAX_FRAME_BYTES = 32 * 1024 * 1024;
/** Input for a host that is out of reach for the moment. */
const MAX_HELD_BYTES = 1024 * 1024;
/** How often a connection is made anew within a minute before its terminals count as lost. */
const MAX_BREAKS = 5;
const BUSY_RETRY_MS = 100;
const BUSY_RETRIES = 30;
const HANGUP: PtyExitEvent = { exitCode: 0, signal: NodeOS.constants.signals.SIGHUP };

export interface ListedTerminal {
  readonly id: number;
  readonly label: string;
  readonly cols: number;
  readonly rows: number;
  readonly end: number;
}

/** What a terminal that outlives this server carries. `text` is only for who has the key. */
export interface Kept {
  readonly label: string;
  readonly key: string;
  readonly text: string;
}

type Answer =
  | { readonly type: "spawned"; readonly id: number; readonly pid: number; readonly device: string }
  | { readonly type: "failed"; readonly message: string }
  | { readonly type: "terminals"; readonly terminals: ReadonlyArray<ListedTerminal> }
  | { readonly type: "kept"; readonly text: string }
  | {
      readonly type: "attached";
      readonly id: number;
      readonly pid: number;
      readonly device: string;
      readonly from: number;
      readonly end: number;
      readonly lost: boolean;
      readonly screen: string | null;
    };

type Message =
  | (Answer & { readonly request: number })
  | { readonly type: "welcome"; readonly host: string; readonly pid: number }
  | { readonly type: "refused"; readonly protocol: number; readonly busy: boolean }
  | {
      readonly type: "gap";
      readonly id: number;
      readonly to: number;
      readonly screen: string | null;
    }
  | {
      readonly type: "exited";
      readonly id: number;
      readonly code: number;
      readonly signal: number;
    };

export interface TerminalHostSpawn {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly env: Readonly<Record<string, string>>;
  readonly cwd: string;
  readonly cols: number;
  readonly rows: number;
  readonly keep: Kept | null;
}

/** How many bytes at the end begin a UTF-8 character that is not complete. */
function unfinishedCharacterBytes(bytes: Buffer): number {
  for (let back = 1; back <= Math.min(3, bytes.length); back += 1) {
    const byte = bytes[bytes.length - back]!;
    if ((byte & 0xc0) === 0x80) continue;
    const size = byte >= 0xf0 && byte < 0xf8 ? 4 : byte >= 0xe0 ? 3 : byte >= 0xc0 ? 2 : 1;
    return size > back && byte < 0xf8 ? back : 0;
  }
  return 0;
}

class HostedPty implements PtyProcess {
  readonly lasting: PtyProcess["lasting"];
  private readonly connection: TerminalHostConnection;
  private readonly id: number;
  readonly pid: number;
  readonly device: string;
  private readonly dataListeners = new Set<(data: string, end: number) => void>();
  private readonly exitListeners = new Set<(event: PtyExitEvent) => void>();
  /** Output from before the first listener. */
  private early: Array<readonly [string, number]> | undefined = [];
  private partial: Buffer | undefined;
  private exitEvent: PtyExitEvent | undefined;
  /** Opens the terminal again on another connection. */
  readonly key: string | undefined;
  /** How many bytes of its output have come. */
  received: number;

  constructor(
    connection: TerminalHostConnection,
    terminal: { readonly id: number; readonly pid: number; readonly device: string },
    kept: Pick<Kept, "label" | "key"> | null,
    received: number,
  ) {
    this.connection = connection;
    this.key = kept?.key;
    this.received = received;
    this.id = terminal.id;
    this.pid = terminal.pid;
    this.device = terminal.device;
    this.lasting = kept
      ? {
          id: kept.label,
          saved: (offset) => connection.send({ type: "saved", id: this.id, offset }),
          detach: () => {
            connection.release(this.id);
            connection.send({ type: "detach", id: this.id });
          },
        }
      : undefined;
  }

  write(data: string | Buffer): void {
    this.connection.write(this.id, typeof data === "string" ? Buffer.from(data) : data);
  }

  resize(cols: number, rows: number): void {
    this.connection.send({ type: "resize", id: this.id, cols, rows });
  }

  kill(signal = "SIGHUP"): void {
    const number = NodeOS.constants.signals[signal as NodeJS.Signals];
    if (this.exitEvent === undefined) {
      this.connection.send({ type: "kill", id: this.id, signal: number });
    }
  }

  onData(callback: (data: string, end?: number) => void): () => void {
    this.dataListeners.add(callback);
    const early = this.early;
    this.early = undefined;
    for (const [data, end] of early ?? []) callback(data, end);
    return () => {
      this.dataListeners.delete(callback);
    };
  }

  onExit(callback: (event: PtyExitEvent) => void): () => void {
    if (this.exitEvent) {
      callback(this.exitEvent);
      return () => {};
    }
    this.exitListeners.add(callback);
    return () => {
      this.exitListeners.delete(callback);
    };
  }

  receive(bytes: Buffer, offset: number): void {
    this.received = offset + bytes.length;
    const joined = this.partial ? Buffer.concat([this.partial, bytes]) : bytes;
    const unfinished = unfinishedCharacterBytes(joined);
    const complete = joined.length - unfinished;
    this.partial = unfinished > 0 ? Buffer.from(joined.subarray(complete)) : undefined;
    this.deliver(joined.toString("utf8", 0, complete), offset + bytes.length - unfinished);
  }

  gap(to: number, screen: string | null): void {
    this.received = to;
    this.partial = undefined;
    this.deliver(screen ?? "\r\n[Fox could not keep up and lost output here]\r\n", to);
  }

  exit(event: PtyExitEvent): void {
    if (this.exitEvent) return;
    this.exitEvent = event;
    for (const listener of this.exitListeners) listener(event);
    this.exitListeners.clear();
  }

  private deliver(data: string, end: number): void {
    if (data.length === 0) return;
    if (this.early) this.early.push([data, end]);
    else for (const listener of this.dataListeners) listener(data, end);
  }

  takeEarly() {
    const early = this.early ?? [];
    this.early = [];
    return { text: early.map(([data]) => data).join(""), end: early.at(-1)?.[1] };
  }
}

/** Only this user can have put a socket here, so only this user's host can answer. */
async function assertOwnSocket(path: string): Promise<void> {
  const uid = process.getuid?.();
  const [folder, socket] = await Promise.all([
    NodeFSP.lstat(NodePath.dirname(path)),
    NodeFSP.lstat(path),
  ]);
  const isPrivate = folder.isDirectory() && (folder.mode & 0o077) === 0;
  if (!isPrivate || folder.uid !== uid || socket.uid !== uid) {
    throw new Error("The terminal host's folder is open to another user.");
  }
}

export const canConnect = (path: string): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = NodeNet.createConnection({ path });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });

export class TerminalHostConnection {
  /** Settles when the host has gone or the connection was closed. */
  readonly closed: Promise<void>;
  /** Hears the label of a lasting terminal whose program ended. */
  onEnded: (label: string) => void = () => {};
  private readonly path: string;
  private end: () => void = () => {};
  private socket: NodeNet.Socket | undefined;
  private host: string | undefined;
  private chunks: Buffer[] = [];
  private chunkBytes = 0;
  /** Bytes the first frame in `chunks` needs before parsing makes sense. */
  private wanted = HEADER_BYTES;
  private readonly terminals = new Map<number, HostedPty>();
  private readonly requests = new Map<
    number,
    { readonly resolve: (answer: Answer) => void; readonly reject: (cause: Error) => void }
  >();
  private nextRequest = 1;
  private welcome: { resolve: () => void; reject: (cause: Error) => void } | undefined;
  /** Adoptions that wait for the output up to their end. */
  private readonly catchingUp = new Map<number, { readonly end: number; done: () => void }>();
  /** What is sent while the connection is made anew. */
  private held: Buffer[] | undefined;
  private heldBytes = 0;
  private breaks: number[] = [];
  private isClosed = false;

  private constructor(path: string) {
    this.path = path;
    this.closed = new Promise((resolve) => (this.end = resolve));
  }

  static async open(path: string, signal?: AbortSignal): Promise<TerminalHostConnection> {
    const connection = new TerminalHostConnection(path);
    await connection.link(signal);
    return connection;
  }

  /** Connects and says hello. The server before this one can need a moment to be gone. */
  private async link(signal?: AbortSignal): Promise<void> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        await assertOwnSocket(this.path);
        await this.greet(signal);
        return;
      } catch (error) {
        if (!isBusyError(error)) throw error;
        if (attempt >= BUSY_RETRIES || signal?.aborted) throw error;
        await new Promise((resolve) => setTimeout(resolve, BUSY_RETRY_MS));
      }
    }
  }

  private async greet(signal?: AbortSignal): Promise<void> {
    const socket = NodeNet.createConnection({ path: this.path, ...(signal ? { signal } : {}) });
    this.socket = socket;
    this.chunks = [];
    this.chunkBytes = 0;
    this.wanted = HEADER_BYTES;
    // "close" follows and carries the news.
    socket.on("error", () => {});
    socket.on("data", (chunk) => {
      if (this.socket === socket) this.read(chunk);
    });
    socket.once("close", () => {
      if (this.socket === socket) this.lost();
    });
    const welcomed = new Promise<void>((resolve, reject) => {
      this.welcome = { resolve, reject };
    });
    this.transmit({ type: "hello", protocol: TERMINAL_HOST_PROTOCOL });
    await welcomed;
    // The server decides when to stop, not its terminals.
    socket.unref();
  }

  private lost(): void {
    this.socket = undefined;
    const cause = new Error("The terminal host is gone.");
    if (this.welcome) {
      this.welcome.reject(cause);
      this.welcome = undefined;
      return;
    }
    for (const request of this.requests.values()) request.reject(cause);
    this.requests.clear();
    for (const { done } of this.catchingUp.values()) done();
    this.catchingUp.clear();
    const now = performance.now();
    this.breaks = [...this.breaks.filter((at) => now - at < 60_000), now];
    if (this.isClosed || this.breaks.length > MAX_BREAKS) {
      this.finish();
      return;
    }
    this.held = [];
    this.heldBytes = 0;
    this.resume().catch(() => this.finish());
  }

  /** A connection can break while the host and its terminals live. */
  private async resume(): Promise<void> {
    const before = this.host;
    await this.link();
    if (this.host !== before || this.isClosed) {
      this.socket?.destroy();
      throw new Error("Another terminal host answers.");
    }
    const held = this.held ?? [];
    this.held = undefined;
    const attached = [...this.terminals].map(async ([id, terminal]) => {
      try {
        if (terminal.key === undefined) throw new Error("It ended with the connection.");
        await this.ask(
          { type: "attach", id, key: terminal.key, from: terminal.received },
          (answer) => {
            if (answer.type === "attached" && answer.lost) terminal.gap(answer.from, answer.screen);
          },
        );
      } catch {
        // After another break the terminal gets its next chance there.
        if (this.socket === undefined) return;
        this.terminals.delete(id);
        terminal.exit(HANGUP);
      }
    });
    // Behind the requests above: the host takes input only for a terminal that is open here.
    for (const frame of held) this.socket?.write(frame);
    await Promise.all(attached);
  }

  private finish(): void {
    this.isClosed = true;
    this.held = undefined;
    this.socket?.destroy();
    this.socket = undefined;
    for (const terminal of this.terminals.values()) terminal.exit(HANGUP);
    this.terminals.clear();
    this.end();
  }

  /** The host closes the connection once it has read all that came before. */
  close(): Promise<void> {
    this.isClosed = true;
    if (this.held) this.socket?.destroy();
    else this.transmit({ type: "bye" });
    return this.closed;
  }

  isOpen(id: number): boolean {
    return this.terminals.has(id);
  }

  async list(): Promise<ReadonlyArray<ListedTerminal>> {
    const answer = await this.ask({ type: "list" });
    return answer.type === "terminals" ? answer.terminals : [];
  }

  async readKept(id: number, key: string): Promise<string> {
    const answer = await this.ask({ type: "keep", id, key });
    if (answer.type !== "kept") throw new Error("The terminal host gave a wrong answer.");
    return answer.text;
  }

  /** Ends a terminal that no server can show. */
  discard(id: number): void {
    this.send({ type: "discard", id });
  }

  async spawn(input: TerminalHostSpawn, signal?: AbortSignal): Promise<PtyProcess> {
    let spawned: HostedPty | undefined;
    await this.ask(
      { type: "spawn", ...input },
      (answer) => {
        if (answer.type !== "spawned") return;
        spawned = new HostedPty(this, answer, input.keep, 0);
        this.terminals.set(answer.id, spawned);
      },
      signal,
    );
    if (!spawned) throw new Error("The terminal host gave a wrong answer.");
    return spawned;
  }

  async adopt(terminal: ListedTerminal, key: string, from: number | null) {
    let adopted: HostedPty | undefined;
    let caughtUp: Promise<void> | undefined;
    const answer = await this.ask({ type: "attach", id: terminal.id, key, from }, (attached) => {
      if (attached.type !== "attached") return;
      adopted = new HostedPty(this, attached, { label: terminal.label, key }, attached.from);
      this.terminals.set(terminal.id, adopted);
      if (attached.end > attached.from) {
        caughtUp = new Promise((done) =>
          this.catchingUp.set(terminal.id, { end: attached.end, done }),
        );
      }
    });
    if (answer.type !== "attached" || !adopted) {
      throw new Error("The terminal host gave a wrong answer.");
    }
    await caughtUp;
    const { text, end } = adopted.takeEarly();
    return {
      process: adopted,
      missed: (answer.screen ?? "") + text,
      end: end ?? answer.from,
      lost: answer.lost,
    };
  }

  release(id: number): void {
    this.terminals.delete(id);
  }

  send(message: object): void {
    this.frame(CONTROL, Buffer.from(JSON.stringify(message)));
  }

  write(id: number, data: Buffer): void {
    const target = Buffer.allocUnsafe(4);
    target.writeUInt32LE(id);
    this.frame(DATA, target, data);
  }

  private transmit(message: object): void {
    this.socket?.write(encode(CONTROL, Buffer.from(JSON.stringify(message))));
  }

  private frame(kind: number, ...parts: ReadonlyArray<Buffer>): void {
    const frame = encode(kind, ...parts);
    if (this.held === undefined) this.socket?.write(frame);
    else if (this.heldBytes + frame.length <= MAX_HELD_BYTES) {
      this.held.push(frame);
      this.heldBytes += frame.length;
    }
  }

  /** `now` sees the answer before any frame that follows it. */
  private ask(
    message: object,
    now: (answer: Answer) => void = () => {},
    signal?: AbortSignal,
  ): Promise<Answer> {
    const request = this.nextRequest++;
    const answered = new Promise<Answer>((resolve, reject) => {
      if (this.isClosed) {
        reject(new Error("The terminal host is gone."));
        return;
      }
      this.requests.set(request, {
        reject,
        resolve: (answer) => {
          if (answer.type === "failed") reject(new Error(answer.message));
          else {
            now(answer);
            resolve(answer);
          }
        },
      });
      signal?.addEventListener("abort", () => reject(new Error("Nobody waits any more.")));
      this.send({ ...message, request });
    });
    return answered.finally(() => this.requests.delete(request));
  }

  private read(chunk: Buffer): void {
    this.chunks.push(chunk);
    this.chunkBytes += chunk.length;
    if (this.chunkBytes < this.wanted) return;
    const bytes = this.chunks.length === 1 ? chunk : Buffer.concat(this.chunks);
    let at = 0;
    this.wanted = HEADER_BYTES;
    while (bytes.length - at >= HEADER_BYTES) {
      const end = at + HEADER_BYTES + bytes.readUInt32LE(at);
      const body = bytes.subarray(at + HEADER_BYTES, end);
      const kind = bytes[at + 4];
      if (end - at > MAX_FRAME_BYTES) return this.distrust();
      if (end > bytes.length) {
        this.wanted = end - at;
        break;
      }
      if (kind === DATA && body.length >= OUTPUT_HEADER_BYTES) {
        const offset = Number(body.readBigUInt64LE(4));
        this.output(body.readUInt32LE(0), offset, body.subarray(OUTPUT_HEADER_BYTES));
      } else {
        const message = kind === CONTROL ? decodeMessage(body) : undefined;
        if (message === undefined) return this.distrust();
        this.message(message);
      }
      at = end;
    }
    this.chunks = at < bytes.length ? [bytes.subarray(at)] : [];
    this.chunkBytes = bytes.length - at;
  }

  /** What the host said makes no sense, so nothing after it would. */
  private distrust(): void {
    this.socket?.destroy();
  }

  private output(id: number, offset: number, bytes: Buffer): void {
    this.terminals.get(id)?.receive(bytes, offset);
    this.arrived(id, offset + bytes.length);
  }

  private arrived(id: number, offset: number): void {
    const catching = this.catchingUp.get(id);
    if (catching && offset >= catching.end) {
      this.catchingUp.delete(id);
      catching.done();
    }
  }

  private message(message: Message): void {
    switch (message.type) {
      case "welcome":
        this.host = message.host;
        this.welcome?.resolve();
        this.welcome = undefined;
        return;
      case "refused":
        this.welcome?.reject(
          message.busy
            ? new PtyHostBusyError({})
            : new Error(`The terminal host speaks protocol ${message.protocol}.`),
        );
        return;
      case "gap":
        this.terminals.get(message.id)?.gap(message.to, message.screen);
        this.arrived(message.id, message.to);
        return;
      case "exited": {
        const terminal = this.terminals.get(message.id);
        this.terminals.delete(message.id);
        this.send({ type: "forget", id: message.id });
        if (terminal?.lasting) this.onEnded(terminal.lasting.id);
        terminal?.exit({ exitCode: message.code, signal: message.signal });
        return;
      }
      default: {
        const request = this.requests.get(message.request);
        if (request) request.resolve(message);
        // Whoever asked for it has given up.
        else if (message.type === "spawned") this.discard(message.id);
      }
    }
  }
}

function encode(kind: number, ...parts: ReadonlyArray<Buffer>): Buffer {
  const header = Buffer.allocUnsafe(HEADER_BYTES);
  header.writeUInt32LE(parts.reduce((length, part) => length + part.length, 0));
  header[4] = kind;
  return Buffer.concat([header, ...parts]);
}

function decodeMessage(body: Buffer): Message | undefined {
  try {
    const message: unknown = JSON.parse(body.toString());
    return typeof message === "object" && message !== null && "type" in message
      ? (message as Message)
      : undefined;
  } catch {
    return undefined;
  }
}
