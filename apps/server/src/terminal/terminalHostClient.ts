import * as NodeNet from "node:net";
import * as NodeOS from "node:os";

import type { PtyExitEvent, PtyProcess } from "@t3tools/shared/PtyAdapter";

/** Part of the socket's name; see docs/internals/20_terminal-host.md before raising it. */
export const TERMINAL_HOST_PROTOCOL = 1;

const CONTROL = 0;
const DATA = 1;
const HEADER_BYTES = 5;
const HANGUP: PtyExitEvent = { exitCode: 0, signal: NodeOS.constants.signals.SIGHUP };

interface Listed {
  readonly id: number;
  readonly pid: number;
  readonly device: string;
  readonly cols: number;
  readonly rows: number;
  readonly keep: string | null;
  readonly end: number;
}

type Answer =
  | { readonly type: "spawned"; readonly id: number; readonly pid: number; readonly device: string }
  | { readonly type: "failed"; readonly message: string }
  | { readonly type: "terminals"; readonly terminals: ReadonlyArray<Listed> }
  | {
      readonly type: "attached";
      readonly id: number;
      readonly from: number;
      readonly end: number;
      readonly lost: boolean;
      readonly screen: string | null;
    };

type Message =
  | (Answer & { readonly request: number })
  | { readonly type: "welcome"; readonly host: string; readonly pid: number }
  | { readonly type: "refused"; readonly protocol: number }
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
  readonly keep: string | null;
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

  constructor(
    connection: TerminalHostConnection,
    terminal: Pick<Listed, "id" | "pid" | "device">,
    keep: boolean,
  ) {
    this.connection = connection;
    this.id = terminal.id;
    this.pid = terminal.pid;
    this.device = terminal.device;
    this.lasting = keep
      ? {
          id: connection.terminalName(terminal.id),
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
    const joined = this.partial ? Buffer.concat([this.partial, bytes]) : bytes;
    const unfinished = unfinishedCharacterBytes(joined);
    const complete = joined.length - unfinished;
    this.partial = unfinished > 0 ? Buffer.from(joined.subarray(complete)) : undefined;
    this.deliver(joined.toString("utf8", 0, complete), offset + bytes.length - unfinished);
  }

  gap(to: number, screen: string | null): void {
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

export class TerminalHostConnection {
  /** Settles when the host has gone or the connection was closed. */
  readonly closed: Promise<void>;
  private readonly socket: NodeNet.Socket;
  private host = "";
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

  private constructor(socket: NodeNet.Socket) {
    this.socket = socket;
    this.closed = new Promise((resolve) => {
      socket.once("close", () => {
        const cause = new Error("The terminal host is gone.");
        this.welcome?.reject(cause);
        for (const request of this.requests.values()) request.reject(cause);
        this.requests.clear();
        for (const { done } of this.catchingUp.values()) done();
        for (const terminal of this.terminals.values()) terminal.exit(HANGUP);
        this.terminals.clear();
        resolve();
      });
    });
    // "close" follows and carries the news.
    socket.on("error", () => {});
    socket.on("data", (chunk) => this.read(chunk));
  }

  static async open(path: string, signal?: AbortSignal): Promise<TerminalHostConnection> {
    const socket = NodeNet.createConnection({ path, ...(signal ? { signal } : {}) });
    const connection = new TerminalHostConnection(socket);
    const welcomed = new Promise<void>((resolve, reject) => {
      connection.welcome = { resolve, reject };
    });
    connection.send({ type: "hello", protocol: TERMINAL_HOST_PROTOCOL });
    await welcomed;
    connection.welcome = undefined;
    // The server decides when to stop, not its terminals.
    socket.unref();
    return connection;
  }

  close(): void {
    this.socket.end();
  }

  terminalName(id: number): string {
    return `${this.host}-${id}`;
  }

  async list(): Promise<ReadonlyArray<Listed>> {
    const answer = await this.ask({ type: "list" });
    return answer.type === "terminals" ? answer.terminals : [];
  }

  async spawn(input: TerminalHostSpawn): Promise<PtyProcess> {
    let spawned: HostedPty | undefined;
    await this.ask({ type: "spawn", ...input }, (answer) => {
      if (answer.type !== "spawned") return;
      spawned = new HostedPty(this, answer, input.keep !== null);
      this.terminals.set(answer.id, spawned);
    });
    if (!spawned) throw new Error("The terminal host gave a wrong answer.");
    return spawned;
  }

  async adopt(terminal: Listed, from: number | null) {
    const adopted = new HostedPty(this, terminal, true);
    let caughtUp: Promise<void> | undefined;
    const answer = await this.ask({ type: "attach", id: terminal.id, from }, (attached) => {
      if (attached.type !== "attached") return;
      this.terminals.set(terminal.id, adopted);
      if (attached.end > attached.from) {
        caughtUp = new Promise((done) =>
          this.catchingUp.set(terminal.id, { end: attached.end, done }),
        );
      }
    });
    if (answer.type !== "attached") throw new Error("The terminal host gave a wrong answer.");
    await caughtUp;
    const { text, end } = adopted.takeEarly();
    return {
      process: adopted,
      missed: (answer.screen ?? "") + text,
      end: end ?? answer.from,
      lost: answer.lost,
    };
  }

  /** Settles once the host has read the request; it ends the terminals by itself. */
  endTerminals(): Promise<void> {
    this.send({ type: "end" });
    this.close();
    return this.closed;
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

  private frame(kind: number, ...parts: ReadonlyArray<Buffer>): void {
    if (this.socket.destroyed) return;
    const header = Buffer.allocUnsafe(HEADER_BYTES);
    header.writeUInt32LE(parts.reduce((length, part) => length + part.length, 0));
    header[4] = kind;
    this.socket.write(Buffer.concat([header, ...parts]));
  }

  /** `now` sees the answer before any frame that follows it. */
  private ask(message: object, now: (answer: Answer) => void = () => {}): Promise<Answer> {
    const request = this.nextRequest++;
    const answered = new Promise<Answer>((resolve, reject) => {
      if (this.socket.destroyed) {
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
      if (end > bytes.length) {
        this.wanted = end - at;
        break;
      }
      const body = bytes.subarray(at + HEADER_BYTES, end);
      if (bytes[at + 4] === DATA) {
        this.output(body.readUInt32LE(0), Number(body.readBigUInt64LE(4)), body.subarray(12));
      } else {
        this.message(JSON.parse(body.toString()) as Message);
      }
      at = end;
    }
    this.chunks = at < bytes.length ? [bytes.subarray(at)] : [];
    this.chunkBytes = bytes.length - at;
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
        return;
      case "refused":
        this.welcome?.reject(new Error(`The terminal host speaks protocol ${message.protocol}.`));
        return;
      case "gap":
        this.terminals.get(message.id)?.gap(message.to, message.screen);
        this.arrived(message.id, message.to);
        return;
      case "exited": {
        const terminal = this.terminals.get(message.id);
        this.terminals.delete(message.id);
        this.send({ type: "forget", id: message.id });
        terminal?.exit({ exitCode: message.code, signal: message.signal });
        return;
      }
      default:
        this.requests.get(message.request)?.resolve(message);
    }
  }
}
