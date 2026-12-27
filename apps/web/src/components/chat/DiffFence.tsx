import { getFiletypeFromFileName } from "@pierre/diffs/utils/getFiletypeFromFileName";
import { use } from "react";

import type { DiffThemeName } from "../../lib/diffRendering";
import { getSyntaxHighlighterPromise } from "../../lib/syntaxHighlighting";
import { cn } from "../../lib/utils";
import { diffFenceFile, diffFenceLines, type DiffFenceLine } from "./diffFence";
import { guessFenceLanguage } from "./MarkdownCodeBlock.logic";

const LINE_CLASS_NAMES = {
  added: "bg-diff-addition/12",
  removed: "bg-diff-deletion/12",
  context: undefined,
  meta: "text-muted-foreground",
} as const;

const SIGN_CLASS_NAMES = {
  added: "text-diff-addition-foreground",
  removed: "text-diff-deletion-foreground",
  context: undefined,
  meta: undefined,
} as const;

const MARK_CLASS_NAMES = {
  added: "rounded-xs bg-diff-addition/25",
  removed: "rounded-xs bg-diff-deletion/25",
  context: undefined,
  meta: undefined,
} as const;

interface Piece {
  readonly start: number;
  readonly text: string;
  readonly color: string | undefined;
  readonly marked: boolean;
}

/** Cuts a line's colored tokens where its changed words begin and end. */
function linePieces(
  line: DiffFenceLine,
  tokens: ReadonlyArray<{ readonly content: string; readonly color?: string | undefined }>,
): ReadonlyArray<Piece> {
  const cuts = line.marks.flat();
  const pieces: Piece[] = [];
  let at = 1;
  for (const { content, color } of tokens) {
    const end = at + content.length;
    const edges = [at, ...cuts.filter((cut) => cut > at && cut < end), end];
    for (let index = 1; index < edges.length; index += 1) {
      const start = edges[index - 1]!;
      pieces.push({
        start,
        text: line.text.slice(start, edges[index]),
        color,
        marked: line.marks.some(([from, to]) => start >= from && start < to),
      });
    }
    at = end;
  }
  return pieces;
}

/** A diff in a reply: code colors, tinted lines and marked words, still plain selectable text. */
export function DiffFence({
  code,
  lines,
  fileName,
  themeName,
}: {
  code: string;
  lines: NonNullable<ReturnType<typeof diffFenceLines>>;
  fileName: string | null;
  themeName: DiffThemeName;
}) {
  const source = lines.map(({ kind, text }) => (kind === "meta" ? "" : text.slice(1))).join("\n");
  const file = diffFenceFile(code) ?? fileName;
  const language =
    (file ? getFiletypeFromFileName(file) : null) ?? guessFenceLanguage(source) ?? "text";
  const highlighter = use(getSyntaxHighlighterPromise(language));
  const { tokens } = highlighter.codeToTokens(source, { lang: language, theme: themeName });
  return (
    <div className="chat-markdown-shiki">
      <pre className="shiki">
        <code className="block w-max min-w-full">
          {lines.map((line, index) => (
            // oxlint-disable-next-line react/no-array-index-key -- a finished diff's lines never move
            <span key={index} className={cn("block", LINE_CLASS_NAMES[line.kind])}>
              {line.kind === "meta" ? (
                line.text
              ) : (
                <>
                  <span className={SIGN_CLASS_NAMES[line.kind]}>{line.text.slice(0, 1)}</span>
                  {linePieces(line, tokens[index] ?? []).map((piece) => (
                    <span
                      key={piece.start}
                      className={piece.marked ? MARK_CLASS_NAMES[line.kind] : undefined}
                      style={piece.color ? { color: piece.color } : undefined}
                    >
                      {piece.text}
                    </span>
                  ))}
                </>
              )}
              {"\n"}
            </span>
          ))}
        </code>
      </pre>
    </div>
  );
}
