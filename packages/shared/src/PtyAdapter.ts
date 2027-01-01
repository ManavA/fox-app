import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export class PtySpawnError extends Schema.TaggedError<PtySpawnError>()("PtySpawnError", {
  adapter: Schema.String,
  shell: Schema.optional(Schema.String),
  attemptedShells: Schema.optional(Schema.Array(Schema.String)),
  detail: Schema.optional(Schema.String),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    if (this.detail !== undefined) return this.detail;
    const shell = this.shell === undefined ? "" : ` '${this.shell}'`;
    const attemptedShells =
      this.attemptedShells === undefined || this.attemptedShells.length === 0
        ? ""
        : ` Tried shells: ${this.attemptedShells.join(", ")}.`;
    return `Failed to spawn PTY process${shell} with ${this.adapter}.${attemptedShells}`;
  }
}

/** The program that keeps terminals serves one caller, and that is not this server. */
export class PtyHostBusyError extends Schema.TaggedError<PtyHostBusyError>()(
  "PtyHostBusyError",
  {},
) {
  override get message(): string {
    return "This terminal did not open. Another program is using Fox's terminal host.";
  }
}

export interface PtyExitEvent {
  exitCode: number;
  signal: number | null;
}

/** What a PTY receives for client terminal input, whose `binary` data is one byte per code unit. */
export function ptyInput(data: string, binary: boolean | undefined): string | Buffer {
  return binary ? Buffer.from(data, "latin1") : data;
}

/** A terminal that outlives the server that opened it. */
export interface LastingPty {
  /** The same for every server that adopts it. */
  readonly id: string;
  /** Tells that everything before this offset is stored, so that it need not be kept. */
  saved(offset: number): void;
  /** Stops listening and leaves the terminal running for the next server. */
  detach(): void;
}

export interface PtyProcess {
  readonly pid: number;
  readonly lasting?: LastingPty | undefined;
  /** Path of the terminal device the shell reads, where the host has one. */
  readonly device?: string | undefined;
  write(data: string | Buffer): void;
  resize(cols: number, rows: number): void;
  kill(signal?: string): void;
  /** `end` is the offset after `data` in the bytes of a lasting terminal. */
  onData(callback: (data: string, end?: number) => void): () => void;
  onExit(callback: (event: PtyExitEvent) => void): () => void;
}

export interface PtySpawnInput {
  shell: string;
  args?: string[];
  cwd: string;
  cols: number;
  rows: number;
  env: NodeJS.ProcessEnv;
  /** What the next server needs to adopt this terminal. Without it, it ends with this server. */
  keep?: string | undefined;
}

export interface PtySurvivor {
  readonly id: string;
  readonly keep: string;
  readonly cols: number;
  readonly rows: number;
  /** Ends it: nobody could show it. */
  readonly discard: Effect.Effect<void>;
  /** Continues after `from`, or with everything that is left when that is null. */
  readonly adopt: (from: number | null) => Effect.Effect<AdoptedPty, PtySpawnError>;
}

export interface AdoptedPty {
  readonly process: PtyProcess;
  /** Output since `from`. `onData` begins after it. */
  readonly missed: string;
  readonly end: number;
  /** Some output after `from` no longer exists; `missed` starts with the screen it left. */
  readonly lost: boolean;
}

export class PtyAdapter extends Context.Service<
  PtyAdapter,
  {
    readonly spawn: (
      input: PtySpawnInput,
    ) => Effect.Effect<PtyProcess, PtySpawnError | PtyHostBusyError>;
    /** Terminals of an earlier server that still run and are not open here. */
    readonly survivors?: Effect.Effect<ReadonlyArray<PtySurvivor>, PtyHostBusyError>;
  }
>()("@t3tools/shared/PtyAdapter") {}
