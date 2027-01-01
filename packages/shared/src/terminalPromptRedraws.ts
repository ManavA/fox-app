const PROMPT_MARK = /\u001b\]133;([ABCDP])[^\u0007\u001b]*(?:\u0007|\u001b\\)/gu;
const REDRAW_START = /\r(?:\r|\u001b\[[\d;]*[AmJK])*\u001b\[\d*[JK](?:\r|\u001b\[[\d;]*[AmJK])*$/u;

const TYPED_LINE =
  /(\u001b\]133;B[^\u0007\u001b]*(?:\u0007|\u001b\\))([^]*?)(?=\u001b\]133;([ABCDP])([^\u0007\u001b]*))/gu;
const ROW_END = / \r(?=\u001b\[K|[^\u0000-\u001f])/gu;
const MODE_SWITCH = /\u001b(?:\[\?[\d;]*[hl]|[=>])/gu;
const ENTER = /(?:\u001b\[\?[\d;]*[hl])*\r*\n(?:\u001b\[\?[\d;]*[hl])*$/u;
const CURSOR_MOVE = /\r|\u001b\[[\d;]*[ABCDGHf]/u;
/** The shell integration cuts longer commands. */
const MAX_REPORTED_BYTES = 512;

/** Makes the prompts in the output of a shell fit a width other than the one they were drawn at. */
export function fitPromptsToAnyWidth(history: string): string {
  if (!history.includes("\u001b]133;P")) return history;
  return withoutPromptRedraws(history).replace(
    TYPED_LINE,
    (all, mark: string, typed: string, next: string, fields: string) => {
      if (next !== "C") return all;
      const enter = ENTER.exec(typed);
      if (enter === null || !CURSOR_MOVE.test(typed.slice(0, enter.index))) return all;
      const command = reportedLine(fields);
      if (command !== null) return `${mark}\u001b[K${command}${enter[0]}`;
      // The shell goes to the next row with a space and a return. A wider row would lose its text.
      return rowsUp(typed) === 0 ? mark + typed.replace(ROW_END, "") : all;
    },
  );
}

/** The command that the shell reports, when it is one whole line that a terminal shows as it is. */
function reportedLine(fields: string): string | null {
  const encoded = /;cmdline_url=([^;]*)/u.exec(fields)?.[1];
  if (!encoded) return null;
  try {
    const command = decodeURIComponent(encoded);
    const isWhole = new TextEncoder().encode(command).byteLength < MAX_REPORTED_BYTES;
    return isWhole && !/\p{Cc}/u.test(command) ? command : null;
  } catch {
    return null;
  }
}

/**
 * Keeps only the last drawing of each prompt. When the width changes, the shell moves up by the
 * rows its prompt had at that width and clears. At another width those moves reach older output.
 * What a program switched on or off in between stays.
 */
function withoutPromptRedraws(history: string): string {
  let kept = "";
  let from = 0;
  let prompt: number | null = null;
  for (const mark of history.matchAll(PROMPT_MARK)) {
    if (mark[1] === "B") continue;
    if (mark[1] !== "P") {
      prompt = null;
      continue;
    }
    if (prompt !== null) {
      const drawn = history.slice(prompt, mark.index);
      const start = REDRAW_START.exec(drawn)?.[0];
      // Fewer moves up than line feeds: something else was printed since, such as a job report.
      if (start !== undefined && drawn.split("\n").length - 1 <= rowsUp(start)) {
        kept += history.slice(from, prompt) + (drawn.match(MODE_SWITCH)?.join("") ?? "");
        from = mark.index;
      }
    }
    prompt = mark.index;
  }
  return kept + history.slice(from);
}

function rowsUp(text: string): number {
  let rows = 0;
  for (const [, count] of text.matchAll(/\u001b\[(\d*)A/gu)) rows += Number(count || 1);
  return rows;
}

/** Drops the prompts at the end that wait for text. The next shell draws its own. */
export function withoutIdlePrompt(history: string, reset: string): string {
  let text = history;
  for (;;) {
    const end = text.endsWith(reset) ? text.length - reset.length : text.length;
    const start = text.lastIndexOf("\u001b]133;A", end);
    if (start < 0) return text;
    const prompt = text.slice(start, end);
    const marks = [...prompt.matchAll(PROMPT_MARK)];
    const last = marks.at(-1);
    if (last?.[1] !== "B") return text;
    const typed = prompt
      .slice(last.index + last[0].length)
      .replace(/\u001b\[[\x20-\x3f]*[\x40-\x7e]/gu, "");
    if (/[^\r ]/u.test(typed)) return text;
    text = text.slice(0, start);
  }
}
