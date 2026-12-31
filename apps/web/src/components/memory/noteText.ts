import { MEMORY_NOTE_MAX_CHARS } from "@t3tools/contracts/memory";

/** A message as one line that fits into a note, cut after a sentence where it can be. */
export function noteText(message: string): string {
  const line = message
    .replace(/[*_`#>]+/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
  if (line.length <= MEMORY_NOTE_MAX_CHARS) return line;
  const start = line.slice(0, MEMORY_NOTE_MAX_CHARS);
  const sentence = start.search(/[.!?][^.!?]*$/u);
  if (sentence > 0) return start.slice(0, sentence + 1);
  const word = start.lastIndexOf(" ");
  return word > 0 ? start.slice(0, word) : start;
}
