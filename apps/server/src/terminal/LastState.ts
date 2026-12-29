import { NATIVE_TERMINAL_AGENTS } from "@t3tools/contracts/terminal";
import * as Schema from "effect/Schema";

import type { CommandTimer } from "./CommandTimer.ts";

/** What a shell was doing, kept beside its history so that it can come back there. */
export interface LastState {
  /** The folder the terminal belongs to. A record of another one is of no use. */
  readonly cwd: string;
  readonly directory: string | null;
  /** What to offer again, or the name of an agent started by hand. */
  readonly command: string | null;
}

const LastState = Schema.fromJsonString(
  Schema.Struct({
    cwd: Schema.String,
    directory: Schema.NullOr(Schema.String),
    command: Schema.NullOr(Schema.String),
  }),
);
export const decodeLastState = Schema.decodeUnknownOption(LastState);
export const encodeLastState = Schema.encodeSync(LastState);

const AGENTS = new Set<string>([
  ...Object.values(NATIVE_TERMINAL_AGENTS).flatMap(({ commands }) => commands),
  "aider",
  "amp",
  "copilot",
  "crush",
  "cursor-agent",
  "gemini",
  "goose",
  "pi",
]);

const programOf = (typed: string) =>
  typed
    .trim()
    .split(/\s+/)
    .find((word) => !/^\w+=/.test(word))
    ?.split("/")
    .at(-1);

/** The agent the person started by hand. Running it again would begin another conversation. */
export function typedAgent(typed: string | null): string | null {
  const program = typed === null ? undefined : programOf(typed);
  return program !== undefined && AGENTS.has(program) ? program : null;
}

/** The typed command if Fox may offer to run it again, else null. */
export function repeatableCommand(typed: string | null): string | null {
  if (typed === null || typed === "" || /^\s|[\p{Cc}\uFFFD]/u.test(typed)) return null;
  // Shells cut the text they report at 512 bytes.
  if (Buffer.byteLength(typed) >= 512) return null;
  const program = programOf(typed);
  // A shell that was leaving has nothing to repeat.
  if (program === undefined || program === "exit" || program === "logout") return null;
  return AGENTS.has(program) ? null : typed;
}

export interface ShellPosition {
  directory: string | null;
  /** Reported while a command ran, so possibly by a program on another computer. */
  foreignDirectory: string | null;
  /** The offer that nobody has answered yet. */
  interruptedCommand: string | null;
}

export const makeShellPosition = (
  directory: string | null = null,
  interruptedCommand: string | null = null,
): ShellPosition => ({ directory, foreignDirectory: null, interruptedCommand });

/** Reads one chunk's effect. Returns the command to save. */
export function followShell(
  position: ShellPosition,
  timer: CommandTimer,
  reportedDirectory: string | null,
): string | null {
  if (timer.running !== null) {
    position.foreignDirectory = reportedDirectory;
    position.interruptedCommand = null;
    return timer.running.repeatable ?? timer.running.agent;
  }
  if (reportedDirectory !== null && reportedDirectory !== position.foreignDirectory) {
    position.directory = reportedDirectory;
    position.foreignDirectory = null;
  }
  return position.interruptedCommand;
}
