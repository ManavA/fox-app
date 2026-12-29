import * as Schema from "effect/Schema";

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

const SAVED_MARK = /\u001b\]6973;([\w-]+);(\d+)\u0007/g;

/** Goes into the history file after the text that reaches to `offset` of the terminal's output. */
export const savedMark = (terminal: string, offset: number): string =>
  `\u001b]6973;${terminal};${offset}\u0007`;

export const withoutSavedMarks = (text: string): string =>
  text.includes("\u001b]6973;") ? text.replace(SAVED_MARK, "") : text;

/** The text up to the last mark of `terminal`, and where its output goes on. */
export function readSavedHistory(text: string, terminal: string) {
  const mark = [...text.matchAll(SAVED_MARK)].findLast((match) => match[1] === terminal);
  return mark === undefined
    ? { history: withoutSavedMarks(text), offset: 0 }
    : { history: withoutSavedMarks(text.slice(0, mark.index)), offset: Number(mark[2]) };
}
