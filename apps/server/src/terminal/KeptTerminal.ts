import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { CommandTimer } from "./CommandTimer.ts";

/** What the terminal host keeps with a shell, so that the next server can adopt it. */
const KeptTerminal = Schema.fromJsonString(
  Schema.Struct({
    threadId: Schema.String,
    terminalId: Schema.String,
    cwd: Schema.String,
    startDirectory: Schema.String,
    worktreePath: Schema.NullOr(Schema.String),
    env: Schema.NullOr(Schema.Record(Schema.String, Schema.String)),
    unsetEnv: Schema.Array(Schema.String),
    stopOnSettle: Schema.Boolean,
    shell: Schema.String,
    /** The shell reports its commands. */
    integrated: Schema.Boolean,
  }),
);
export const decodeKeptTerminal = Schema.decodeUnknownOption(KeptTerminal);
export const encodeKeptTerminal = Schema.encodeSync(KeptTerminal);

/** What a terminal shows beside its text. The next server cannot read it from later output. */
export interface ShellState {
  readonly title: string | null;
  readonly directory: string | null;
  readonly running: CommandTimer["running"];
  readonly promptAt: number | null;
  readonly typed: CommandTimer["typed"];
  /** The program wants to hear when the colours change. */
  readonly colorReports?: boolean;
}

const ShellState = Schema.fromJsonString(
  Schema.Struct({
    title: Schema.NullOr(Schema.String),
    directory: Schema.NullOr(Schema.String),
    running: Schema.NullOr(
      Schema.Struct({
        startedAt: Schema.Finite,
        text: Schema.NullOr(Schema.String),
        repeatable: Schema.NullOr(Schema.String),
        agent: Schema.NullOr(Schema.String),
      }),
    ),
    promptAt: Schema.NullOr(Schema.Finite),
    typed: Schema.Literals(["nothing", "text", "line"]),
    colorReports: Schema.optionalKey(Schema.Boolean),
  }),
);
const decodeShellState = Schema.decodeUnknownOption(ShellState);
const encodeShellState = Schema.encodeSync(ShellState);

/** The number of the OSC. History keeps none that a program prints. */
export const SAVED_MARK_CODE = "6973;";
const SAVED_MARK = /\u001b\]6973;([\w-]+);(\d{1,15});([\w%.!~*'()-]*)\u0007/g;

/**
 * `terminal` is a random name, new for each terminal, so that no program can guess it. The mark
 * goes into the history file after the text that reaches to `offset` of the terminal's output, with
 * the state at that offset. One write holds all three, so a crash cannot make them disagree.
 */
export const savedMark = (terminal: string, offset: number, state: ShellState): string =>
  `\u001b]${SAVED_MARK_CODE}${terminal};${offset};${encodeURIComponent(encodeShellState(state))}\u0007`;

export const withoutSavedMarks = (text: string): string =>
  text.includes(`\u001b]${SAVED_MARK_CODE}`) ? text.replace(SAVED_MARK, "") : text;

function readShellState(encoded: string): ShellState | null {
  try {
    return Option.getOrNull(decodeShellState(decodeURIComponent(encoded)));
  } catch {
    return null;
  }
}

/** The text up to the last mark of `terminal`, where its output goes on and the state there. */
export function readSavedHistory(text: string, terminal: string) {
  const mark = [...text.matchAll(SAVED_MARK)].findLast((match) => match[1] === terminal);
  return mark === undefined
    ? { history: withoutSavedMarks(text), offset: 0, state: null }
    : {
        history: withoutSavedMarks(text.slice(0, mark.index)),
        offset: Number(mark[2]),
        state: readShellState(mark[3]!),
      };
}
