import { MEMORY_NOTE_MAX_CHARS } from "@t3tools/contracts/memory";

const plainLine = (text: string) =>
  text
    .replace(/[*_`#>]+/gu, "")
    .replace(/\s+/gu, " ")
    .trim();

/** What a message still says once `note` was saved from its start. All of it for another note. */
export function withoutNote(message: string, note: string): string {
  if (plainLine(message) === note) return "";
  for (let end = note.length; end < message.length; end++) {
    const start = plainLine(message.slice(0, end));
    if (start.length > note.length) break;
    if (start === note && !/[\p{L}\p{N}]/u.test(message[end]!))
      return message.slice(end).trimStart();
  }
  return message;
}

/** A message as one line that fits into a note, cut after a sentence where it can be. */
export function noteText(message: string): string {
  const line = plainLine(message);
  if (line.length <= MEMORY_NOTE_MAX_CHARS) return line;
  const start = line.slice(0, MEMORY_NOTE_MAX_CHARS);
  const sentence = start.search(/[.!?][^.!?]*$/u);
  if (sentence > 0) return start.slice(0, sentence + 1);
  const word = start.lastIndexOf(" ");
  return word > 0 ? start.slice(0, word) : start;
}
