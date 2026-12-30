import {
  dotenvNameLine,
  sourceHighlightLanguage,
} from "@t3tools/client-runtime/highlighting-extensions";
import { diffWordsWithSpace } from "diff";

export interface DiffFenceLine {
  readonly kind: "added" | "removed" | "context" | "meta";
  /** The whole line, its sign included. */
  readonly text: string;
  /** The changed words, as offsets into `text`. */
  readonly marks: ReadonlyArray<readonly [start: number, end: number]>;
}

const META =
  /^(?:diff --git |index [0-9a-f]+\.\.|--- |\+\+\+ |@@ |(?:new|deleted) file mode |similarity index |rename (?:from|to) |\\ No newline)/;
const MAX_MARKED_LINE = 500;

function changedWords(removed: string, added: string) {
  const marks = { removed: [] as Array<[number, number]>, added: [] as Array<[number, number]> };
  let removedAt = 1;
  let addedAt = 1;
  let kept = 0;
  for (const { value, added: isAdded, removed: isRemoved } of diffWordsWithSpace(removed, added)) {
    if (isRemoved) marks.removed.push([removedAt, removedAt + value.length]);
    if (isAdded) marks.added.push([addedAt, addedAt + value.length]);
    if (!isAdded && !isRemoved) kept += value.trim().length;
    if (!isAdded) removedAt += value.length;
    if (!isRemoved) addedAt += value.length;
  }
  // Two lines with little in common are a rewrite; marking nearly all of both says nothing.
  return kept * 3 >= Math.min(removed.trim().length, added.trim().length) ? marks : null;
}

/** The lines of a diff fence with changed words marked, or null when it changes no lines. */
export function diffFenceLines(code: string): ReadonlyArray<DiffFenceLine> | null {
  const lines = code
    .replace(/\n$/, "")
    .split("\n")
    .map((text): { -readonly [Key in keyof DiffFenceLine]: DiffFenceLine[Key] } => ({
      kind: META.test(text)
        ? "meta"
        : text.startsWith("+")
          ? "added"
          : text.startsWith("-")
            ? "removed"
            : "context",
      text,
      marks: [],
    }));
  if (!lines.some(({ kind }) => kind === "added" || kind === "removed")) return null;
  for (let start = 0; start < lines.length;) {
    let middle = start;
    while (lines[middle]?.kind === "removed") middle += 1;
    let end = middle;
    while (lines[end]?.kind === "added") end += 1;
    for (let pair = 0; start + pair < middle && middle + pair < end; pair += 1) {
      const removed = lines[start + pair]!;
      const added = lines[middle + pair]!;
      if (Math.max(removed.text.length, added.text.length) > MAX_MARKED_LINE) continue;
      const marks = changedWords(removed.text.slice(1), added.text.slice(1));
      if (!marks) continue;
      removed.marks = marks.removed;
      added.marks = marks.added;
    }
    start = Math.max(end, start + 1);
  }
  return lines;
}

/** The file a diff names, for its language. */
export function diffFenceFile(code: string): string | null {
  return /^\+\+\+ (?:b\/)?([^\t\n]+)/m.exec(code)?.[1] ?? null;
}

export interface StepDiffLine extends DiffFenceLine {
  /** The line's place in the file: the old file for a removed line, else the new one. */
  readonly number: number | null;
  readonly fileName?: string;
}

/** A patch as the lines worth showing in a chat: no file headers, and a "⋯" where it skips. */
export function stepDiffLines(
  patch: string,
  fallbackFileName?: string,
): ReadonlyArray<StepDiffLine> | null {
  const lines = diffFenceLines(patch);
  if (!lines) return null;
  const files = lines.filter(({ text }) => text.startsWith("+++ ")).length;
  const shown: StepDiffLine[] = [];
  let before = 0;
  let after = 0;
  let startsFile = true;
  let oldFileName: string | undefined;
  let fileName = fallbackFileName;
  let redact = fileName !== undefined && sourceHighlightLanguage(fileName) === "dotenv";
  for (const line of lines) {
    if (line.kind === "meta") {
      const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)/u.exec(line.text);
      const header = /^(---|\+\+\+) ([^\t\r]+)/u.exec(line.text);
      if (header) {
        const name = header[2]!.replace(/^"|"$/gu, "").replace(/^[ab]\//u, "");
        const path = name === "/dev/null" ? undefined : name;
        if (header[1] === "---") {
          oldFileName = path;
        } else {
          fileName = path ?? oldFileName ?? fallbackFileName;
          redact = [oldFileName, fileName].some(
            (file) => file !== undefined && sourceHighlightLanguage(file) === "dotenv",
          );
          if (files > 1 && fileName !== undefined) {
            shown.push({ kind: "meta", text: fileName, fileName, marks: [], number: null });
          }
          startsFile = true;
        }
      }
      if (!hunk) continue;
      if (!startsFile) shown.push({ kind: "meta", text: "⋯", marks: [], number: null });
      startsFile = false;
      before = Number(hunk[1]);
      after = Number(hunk[2]);
      continue;
    }
    shown.push({
      ...line,
      ...(fileName === undefined ? {} : { fileName }),
      ...(redact
        ? { text: line.text.slice(0, 1) + dotenvNameLine(line.text.slice(1)), marks: [] }
        : {}),
      number: line.kind === "removed" ? before : after,
    });
    if (line.kind !== "added") before += 1;
    if (line.kind !== "removed") after += 1;
  }
  return shown;
}
