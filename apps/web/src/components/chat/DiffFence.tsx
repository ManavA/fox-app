import { useSyntaxVisibility } from "./useSyntaxVisibility";
import { sourceHighlightLanguage } from "@t3tools/client-runtime/highlighting-extensions";
import { Suspense, use, useDeferredValue } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { useRenderedAppearance } from "../../hooks/useTheme";
import { useDiffThemeName, type DiffThemeName } from "../../lib/diffRendering";
import { getSyntaxHighlighterPromise } from "../../lib/syntaxHighlighting";
import { cn } from "../../lib/utils";
import { RenderErrorBoundary } from "../RenderErrorBoundary";
import {
  diffFenceFile,
  type diffFenceLines,
  type DiffFenceLine,
  type StepDiffLine,
} from "./diffFenceLines";
import { guessFenceLanguage } from "./MarkdownCodeBlock.logic";

const LINE_CLASS_NAMES = {
  added: "bg-diff-addition/12 terminal-diff-addition",
  removed: "bg-diff-deletion/12 terminal-diff-deletion",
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
  added: "rounded-xs text-black dark:text-white bg-diff-addition/20 terminal-diff-word-addition",
  removed: "rounded-xs text-black dark:text-white bg-diff-deletion/20 terminal-diff-word-deletion",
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

function DiffLines({
  lines,
  tokens,
  gutter,
}: {
  lines: ReadonlyArray<DiffFenceLine & { readonly number?: number | null }>;
  tokens: ReadonlyArray<
    ReadonlyArray<{ readonly content: string; readonly color?: string }>
  > | null;
  gutter?: string | undefined;
}) {
  return lines.map((line, index) => (
    // oxlint-disable-next-line react/no-array-index-key -- a finished diff's lines never move
    <span key={index} className={cn("block", LINE_CLASS_NAMES[line.kind])}>
      {gutter === undefined ? null : (
        <span
          aria-hidden
          className={cn(
            "inline-block shrink-0 pe-3 text-end text-muted-foreground select-none",
            SIGN_CLASS_NAMES[line.kind],
          )}
          style={{ width: gutter }}
        >
          {line.number}
        </span>
      )}
      {line.kind === "meta" ? (
        line.text
      ) : (
        <>
          <span className={SIGN_CLASS_NAMES[line.kind]}>{line.text.slice(0, 1)}</span>
          {linePieces(line, tokens?.[index] ?? [{ content: line.text.slice(1) }]).map((piece) => (
            <span
              key={piece.start}
              className={piece.marked ? MARK_CLASS_NAMES[line.kind] : undefined}
              style={piece.color && !piece.marked ? { color: piece.color } : undefined}
            >
              {piece.text}
            </span>
          ))}
        </>
      )}
      {"\n"}
    </span>
  ));
}

const diffSource = (lines: ReadonlyArray<DiffFenceLine>) =>
  lines.map(({ kind, text }) => (kind === "meta" ? "" : text.slice(1))).join("\n");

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
  const source = diffSource(lines);
  const file = diffFenceFile(code) ?? fileName;
  const language =
    (file ? sourceHighlightLanguage(file) : null) ?? guessFenceLanguage(source) ?? "text";
  const highlighter = use(getSyntaxHighlighterPromise(language));
  const { tokens } = highlighter.codeToTokens(source, { lang: language, theme: themeName });
  return (
    <div className="chat-markdown-shiki">
      <pre className="shiki">
        <code className="block w-max min-w-full">
          <DiffLines lines={lines} tokens={tokens} />
        </code>
      </pre>
    </div>
  );
}

const EMPTY_DIFF_LINES: ReadonlyArray<StepDiffLine> = [];

interface StepDiffProps {
  lines: ReadonlyArray<StepDiffLine>;
  fileName: string;
  numbered: boolean;
}

/** The change an edit made, in its row. Its colors arrive without moving a line. */
export function StepDiff(props: StepDiffProps) {
  const { visible, observe } = useSyntaxVisibility();
  const lines = useDeferredValue(visible ? props.lines : EMPTY_DIFF_LINES, EMPTY_DIFF_LINES);
  const canHighlight =
    lines === props.lines &&
    lines.length <= 400 &&
    lines.every((line) => line.text.length <= 1_000) &&
    lines.reduce((total, line) => total + line.text.length, 0) <= 48 * 1024;
  const plain = <StepDiffFrame {...props} tokens={null} />;
  return (
    <div ref={observe}>
      <RenderErrorBoundary resetKeys={[props.lines]} fallback={plain}>
        <Suspense fallback={plain}>
          {canHighlight ? <ColoredStepDiff {...props} /> : plain}
        </Suspense>
      </RenderErrorBoundary>
    </div>
  );
}

function ColoredStepDiff(props: StepDiffProps) {
  const theme = useDiffThemeName(useRenderedAppearance());
  const groups: Array<{ language: string; lines: StepDiffLine[] }> = [];
  const languages = new Map<string, string>();
  let fileName = props.fileName;
  for (const line of props.lines) {
    const startsFile = line.fileName !== undefined && line.kind === "meta";
    fileName = line.fileName ?? fileName;
    let language = languages.get(fileName);
    if (language === undefined) {
      language = sourceHighlightLanguage(fileName);
      languages.set(fileName, language);
    }
    const group = groups.at(-1);
    if (group?.language === language && !startsFile) {
      group.lines.push(line);
    } else {
      groups.push({ language, lines: [line] });
    }
  }
  const needed = new Set(languages.values());
  const highlighter = use(getSyntaxHighlighterPromise(needed.values().next().value ?? "text"));
  for (const language of needed) use(getSyntaxHighlighterPromise(language));
  const tokens = groups.flatMap(
    ({ language, lines }) =>
      highlighter.codeToTokens(diffSource(lines), { lang: language, theme }).tokens,
  );

  return <StepDiffFrame {...props} tokens={tokens} />;
}

function StepDiffFrame({
  lines,
  numbered,
  tokens,
}: StepDiffProps & { tokens: React.ComponentProps<typeof DiffLines>["tokens"] }) {
  const wrap = useClientSettings((settings) => settings.wordWrap);
  const digits = String(lines.reduce((most, line) => Math.max(most, line.number ?? 0), 0)).length;
  return (
    <pre className="overflow-x-auto rounded-md border border-border/60 terminal-look:rounded-none terminal-look:border-0 terminal-look:border-s bg-(--code-background) py-1 font-mono text-(length:--font-size-code,var(--text-xs)) leading-normal text-(--code-foreground) select-text [scrollbar-width:thin]">
      <code
        className={cn(
          "block",
          wrap ? "whitespace-pre-wrap wrap-anywhere" : "w-max min-w-full whitespace-pre",
        )}
      >
        <DiffLines
          lines={numbered ? lines : lines.map((line) => ({ ...line, number: null }))}
          tokens={tokens}
          gutter={numbered ? `${digits + 3}ch` : "0.75rem"}
        />
      </code>
    </pre>
  );
}
