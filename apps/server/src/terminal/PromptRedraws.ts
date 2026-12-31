const PROMPT_MARK = /\u001b\]133;([ABCDP])[^\u0007\u001b]*(?:\u0007|\u001b\\)/gu;
const REDRAW_START = /\r(?:\r|\u001b\[[\d;]*[AmJK])*\u001b\[\d*[JK](?:\r|\u001b\[[\d;]*[AmJK])*$/u;

const TYPED_LINE =
  /(\u001b\]133;B[^\u0007\u001b]*(?:\u0007|\u001b\\))([^]*?)(?=\u001b\]133;([ABCDP]))/gu;
const ROW_END = / \r(?=\u001b\[K|[^\u0000-\u001f])/gu;

/** Makes the prompts in the output of a shell fit a width other than the one they were drawn at. */
export function fitPromptsToAnyWidth(history: string): string {
  if (!history.includes("\u001b]133;P")) return history;
  return withoutPromptRedraws(history).replace(TYPED_LINE, (all, mark, typed: string, next) =>
    // The shell goes to the next row with a space and a return. A wider row would lose its text.
    next === "C" && rowsUp(typed) === 0 ? mark + typed.replace(ROW_END, "") : all,
  );
}

/**
 * Keeps only the last drawing of each prompt. When the width changes, the shell moves up by the
 * rows its prompt had at that width and clears. At another width those moves reach older output.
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
        kept += history.slice(from, prompt);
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
