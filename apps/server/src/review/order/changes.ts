import type { ChangedRun } from "./patch.ts";
import type { Source } from "./source.ts";
import { type Token, tokenizeLines } from "./tokens.ts";

export interface Replacement {
  readonly removed: ReadonlyArray<Token>;
  readonly added: ReadonlyArray<Token>;
  /** The unchanged token in front, within the changed lines. */
  readonly previous: Token | undefined;
  readonly next: Token | undefined;
}

const MOST_TOKENS = 1_200;

/** What differs between the two sides of the runs, token by token, without comments. */
export function replacements(
  source: Source,
  runs: ReadonlyArray<ChangedRun>,
): ReadonlyArray<Replacement> {
  return runs.flatMap((run) => {
    const read = (lines: ReadonlyArray<string>) =>
      tokenizeLines(lines.join("\n"), source.language).filter(({ kind }) => kind !== "comment");
    const old = read(run.oldLines);
    const now = read(run.newLines);
    return differences(old, now);
  });
}

function differences(
  old: ReadonlyArray<Token>,
  now: ReadonlyArray<Token>,
): ReadonlyArray<Replacement> {
  let start = 0;
  while (start < old.length && start < now.length && old[start]!.text === now[start]!.text) start++;
  let oldEnd = old.length;
  let newEnd = now.length;
  while (oldEnd > start && newEnd > start && old[oldEnd - 1]!.text === now[newEnd - 1]!.text) {
    oldEnd--;
    newEnd--;
  }
  if (oldEnd === start && newEnd === start) return [];
  const rows = oldEnd - start;
  const columns = newEnd - start;
  if (rows === 0 || columns === 0 || rows > MOST_TOKENS || columns > MOST_TOKENS) {
    return [
      {
        removed: old.slice(start, oldEnd),
        added: now.slice(start, newEnd),
        previous: now[start - 1],
        next: now[newEnd],
      },
    ];
  }
  const width = columns + 1;
  const lengths = new Uint16Array((rows + 1) * width);
  for (let i = rows - 1; i >= 0; i--) {
    for (let j = columns - 1; j >= 0; j--) {
      lengths[i * width + j] =
        old[start + i]!.text === now[start + j]!.text
          ? lengths[(i + 1) * width + j + 1]! + 1
          : Math.max(lengths[(i + 1) * width + j]!, lengths[i * width + j + 1]!);
    }
  }
  const found: Array<Replacement> = [];
  let i = 0;
  let j = 0;
  while (i < rows || j < columns) {
    if (i < rows && j < columns && old[start + i]!.text === now[start + j]!.text) {
      i++;
      j++;
      continue;
    }
    const fromI = i;
    const fromJ = j;
    while (
      (i < rows || j < columns) &&
      !(i < rows && j < columns && old[start + i]!.text === now[start + j]!.text)
    ) {
      if (
        j >= columns ||
        (i < rows && lengths[(i + 1) * width + j]! >= lengths[i * width + j + 1]!)
      )
        i++;
      else j++;
    }
    found.push({
      removed: old.slice(start + fromI, start + i),
      added: now.slice(start + fromJ, start + j),
      previous: now[start + fromJ - 1],
      next: now[start + j],
    });
  }
  return found;
}
