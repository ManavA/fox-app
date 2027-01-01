import { classifyChangedFile, type ChangedFileKind } from "@t3tools/shared/changedFileKind";

import { type Declaration, declarations } from "./declarations.ts";
import type { ChangedFile } from "./patch.ts";
import { type Language, languageOf, type Token, tokenize } from "./tokens.ts";

/** A changed file with both of its texts. */
export interface Source {
  readonly file: ChangedFile;
  readonly kind: ChangedFileKind;
  readonly language: Language;
  readonly before: Side;
  readonly after: Side;
  /** Only the patch could be read, so nothing about this file is proven and no lines surround it. */
  readonly partial: boolean;
}

export interface Side {
  readonly text: string;
  readonly lines: ReadonlyArray<string>;
  readonly declarations: ReadonlyArray<Declaration>;
  /** Null when the text does not read as its language. */
  readonly tokens: () => ReadonlyArray<Token> | null;
}

function side(text: string, language: Language): Side {
  const lines = text.split("\n");
  let tokens: ReadonlyArray<Token> | null | undefined;
  return {
    text,
    lines,
    declarations: declarations(lines, language),
    tokens: () => (tokens === undefined ? (tokens = tokenize(text, language)) : tokens),
  };
}

const withoutReturns = (text: string) => text.replaceAll("\r\n", "\n");

export function readSource(file: ChangedFile, before: string | null, after: string | null): Source {
  const kind = classifyChangedFile(file.path);
  const language = languageOf(file.path);
  if (before !== null && after !== null) {
    const source: Source = {
      file,
      kind,
      language,
      before: side(withoutReturns(before), language),
      after: side(withoutReturns(after), language),
      partial: false,
    };
    const holds = file.runs.every(
      (run) =>
        run.oldLines.every(
          (line, index) => source.before.lines[run.oldStart - 1 + index] === line,
        ) &&
        run.newLines.every((line, index) => source.after.lines[run.newStart - 1 + index] === line),
    );
    if (holds) return source;
  }
  const nothing = side("", "other");
  return { file, kind, language: "other", before: nothing, after: nothing, partial: true };
}

const wordPattern = (word: string, flags: string) =>
  new RegExp(`(?<![\\p{L}\\p{N}_$])${word.replaceAll("$", "\\$")}(?![\\p{L}\\p{N}_$])`, flags);

export const hasWord = (text: string, word: string) =>
  text.includes(word) && wordPattern(word, "u").test(text);

export const replaceWord = (text: string, from: string, to: string) =>
  text.replaceAll(wordPattern(from, "gu"), () => to);

/** The tokens inside lines `start` to `start + count - 1`, or null when one crosses an edge. */
export function tokensInLines(
  tokens: ReadonlyArray<Token>,
  start: number,
  count: number,
): { readonly from: number; readonly to: number } | null {
  const first = start - 1;
  const last = first + count - 1;
  let from = tokens.length;
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]!;
    if (token.endLine < first) continue;
    if (token.line < first) return null;
    if (token.line > last) return { from: Math.min(from, index), to: index };
    if (token.endLine > last) return null;
    from = Math.min(from, index);
  }
  return { from, to: tokens.length };
}
