/** A shell reports its commands with OSC 133: C when one starts, D when it ends. */
const MARK = "\x1b]133;";
// A longer one is not a report we can use.
const MAX_REPORT_LENGTH = 4_096;
const LONG_COMMAND_MS = 10_000;

export interface FinishedCommand {
  /** The typed line, when the shell sent it. */
  readonly text: string | null;
  readonly exitCode: number | null;
  readonly durationMs: number;
}

export interface CommandTimer {
  /** The start of a report whose end is in the next chunk. */
  pending: string;
  running: { readonly startedAt: number; readonly text: string | null } | null;
}

export const makeCommandTimer = (): CommandTimer => ({ pending: "", running: null });

/** Reads one chunk of output. Returns the last command that ended in it after running for long. */
export function timeCommands(
  timer: CommandTimer,
  chunk: string,
  now: number,
): FinishedCommand | null {
  let data = chunk;
  if (timer.pending) {
    data = timer.pending + chunk;
    timer.pending = "";
  }
  let finished: FinishedCommand | null = null;
  let start = data.indexOf(MARK);
  while (start !== -1) {
    const from = start + MARK.length;
    const next = data.indexOf("\x1b", from);
    const bell = data.indexOf("\x07", from);
    const end = bell === -1 || (next !== -1 && next < bell) ? next : bell;
    if (end === -1) {
      if (data.length - start <= MAX_REPORT_LENGTH) timer.pending = data.slice(start);
      return finished;
    }
    finished = readReport(timer, data.slice(from, end), now) ?? finished;
    start = data.indexOf(MARK, end);
  }
  const escape = data.lastIndexOf("\x1b");
  if (escape > data.length - MARK.length && MARK.startsWith(data.slice(escape))) {
    timer.pending = data.slice(escape);
  }
  return finished;
}

function readReport(timer: CommandTimer, report: string, now: number): FinishedCommand | null {
  const [kind, ...fields] = report.split(";");
  if (kind === "C") {
    const encoded = fields.find((field) => field.startsWith("cmdline_url="));
    timer.running ??= { startedAt: now, text: encoded ? decodeText(encoded.slice(12)) : null };
    return null;
  }
  // A new prompt ends a command whose shell does not report the end.
  if ((kind !== "D" && kind !== "A") || !timer.running) return null;
  const { startedAt, text } = timer.running;
  timer.running = null;
  const durationMs = now - startedAt;
  if (durationMs < LONG_COMMAND_MS) return null;
  const exitCode = kind === "D" && /^-?\d+$/.test(fields[0] ?? "") ? Number(fields[0]) : null;
  return { text, exitCode, durationMs };
}

/** The first line. A shell cuts long text by bytes, so the end can be half a character. */
function decodeText(encoded: string): string | null {
  const bytes = encoded.replace(/%([0-9a-f]{2})/gi, (_, hex: string) =>
    String.fromCharCode(Number.parseInt(hex, 16)),
  );
  const line = Buffer.from(bytes, "latin1").toString("utf8").trim().split("\n", 1)[0]!;
  return line === "" ? null : line.replace(/\uFFFD+$/, "");
}
