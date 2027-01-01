import {
  applySyntaxOverlays,
  type SyntaxOverlay,
} from "@t3tools/client-runtime/work-log/command-syntax";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { type ReactNode, Fragment, use, type CSSProperties } from "react";

import {
  keyedLines,
  withEmbeddedScripts,
  wordsOf,
  type EmbeddedScript,
  type SyntaxToken,
} from "@t3tools/client-runtime/work-log/embedded-scripts";

import { LRUCache } from "../../lib/lruCache";
import { useDiffThemeName } from "../../lib/diffRendering";
import { getSyntaxHighlighterPromise } from "../../lib/syntaxHighlighting";

const tokenCache = new LRUCache<ReadonlyArray<ReadonlyArray<SyntaxToken>>>(96, 2 * 1024 * 1024);
const MAX_TOKEN_SPANS = 2_400;
const NO_OVERLAYS: ReadonlyArray<SyntaxOverlay> = [];
const NO_EMBEDDED_SCRIPTS: ReadonlyArray<EmbeddedScript> = [];

function syntaxTokenStyle(token: SyntaxToken): CSSProperties {
  const fontStyle = token.fontStyle ?? 0;
  return {
    ...(token.color ? { color: token.color } : {}),
    ...(fontStyle & 1 ? { fontStyle: "italic" } : {}),
    ...(fontStyle & 2 ? { fontWeight: 700 } : {}),
    ...(fontStyle & 4 ? { textDecoration: "underline" } : {}),
  };
}

interface Mark extends SourceRange {
  readonly reason: string;
}

interface SourceRange {
  readonly start: number;
  readonly end: number;
}

interface MarkedToken extends SyntaxToken {
  readonly reasons?: string;
  readonly focusable?: boolean;
}

function markedTokens(tokens: ReadonlyArray<ReadonlyArray<SyntaxToken>>, marks: readonly Mark[]) {
  if (!marks.length) return tokens;
  return tokens.map((line) =>
    line.flatMap((token): MarkedToken[] => {
      const end = token.offset + token.content.length;
      const overlapping = marks.filter((mark) => mark.start < end && mark.end > token.offset);
      if (!overlapping.length) return [token];
      const bounds = [
        ...new Set([
          token.offset,
          end,
          ...overlapping.flatMap((mark) => [
            Math.max(token.offset, mark.start),
            Math.min(end, mark.end),
          ]),
        ]),
      ].sort((a, b) => a - b);
      return bounds.slice(0, -1).map((start, index) => {
        const stop = bounds[index + 1]!;
        const contained = overlapping.filter((mark) => mark.start <= start && mark.end >= stop);
        return {
          ...token,
          offset: start,
          content: token.content.slice(start - token.offset, stop - token.offset),
          ...(contained.length > 0 && {
            reasons: contained.map((mark) => mark.reason).join("\n"),
            focusable: contained.some((mark) => mark.start === start),
          }),
        };
      });
    }),
  );
}

function renderToken(token: MarkedToken, text: string, key: string) {
  const style = syntaxTokenStyle(token);
  if (!token.reasons)
    return (
      <span key={key} style={style}>
        {text}
      </span>
    );
  return (
    <SharedTooltipTrigger
      key={key}
      label={<span className="whitespace-pre-line">{token.reasons}</span>}
      render={
        <span
          aria-label={token.focusable ? `${text}. ${token.reasons}` : undefined}
          tabIndex={token.focusable ? 0 : undefined}
          style={style}
          className="underline decoration-warning/70 underline-offset-3 focus-visible:outline-ring"
        >
          {text}
        </span>
      }
    />
  );
}

/** Suspends during grammar loading; use plain text as the Suspense fallback. */
export function HighlightedTokens({
  code,
  language,
  embedded = NO_EMBEDDED_SCRIPTS,
  overlays = NO_OVERLAYS,
  theme,
  wordClassName,
  marks = [],
  markedLines,
  codeLines = false,
  breakAfter,
  fold,
}: {
  code: string;
  language: string;
  embedded?: ReadonlyArray<EmbeddedScript>;
  overlays?: ReadonlyArray<SyntaxOverlay>;
  theme: "light" | "dark";
  wordClassName?: string | undefined;
  marks?: readonly Mark[];
  markedLines?: readonly number[] | undefined;
  codeLines?: boolean;
  breakAfter?: ReadonlySet<number> | undefined;
  fold?: { start: number; end: number; control: ReactNode } | undefined;
}) {
  const themeName = useDiffThemeName(theme);
  const highlighter = use(getSyntaxHighlighterPromise(language));
  for (const script of embedded) use(getSyntaxHighlighterPromise(script.language));
  const tokenize = (text: string, lang: string) => {
    const key = JSON.stringify([themeName, lang, text]);
    const cached = tokenCache.get(key);
    if (cached) return cached;
    const tokens = highlighter.codeToTokens(text, { lang, theme: themeName }).tokens;
    const count = tokens.reduce((sum, line) => sum + line.length, 0);
    tokenCache.set(key, tokens, (key.length + text.length) * 2 + count * 72);
    return tokens;
  };
  const tokens = applySyntaxOverlays(
    withEmbeddedScripts(code, tokenize(code, language), embedded, tokenize),
    overlays,
  );
  if (tokens.reduce((count, line) => count + line.length, 0) > MAX_TOKEN_SPANS) {
    if (!fold) return code;
    const lines = code.split("\n");
    return (
      <>
        {lines.slice(0, fold.start).join("\n")}
        {"\n"}
        {fold.control}
        {"\n"}
        {lines.slice(fold.end).join("\n")}
      </>
    );
  }
  const lines = keyedLines<MarkedToken>(code, markedTokens(tokens, marks));

  // The compiler requires JSX to recognize this component; `use` alone does not suffice.
  return (
    <>
      {lines.map(({ key, tokens, ending }, index) =>
        fold && index === fold.start ? (
          <Fragment key={key}>
            {fold.control}
            {"\n"}
          </Fragment>
        ) : fold && index > fold.start && index < fold.end ? null : (
          <span
            key={key}
            className={codeLines ? "line" : undefined}
            data-marked-line={markedLines?.includes(index + 1) ? "" : undefined}
          >
            {wordClassName
              ? wordsOf(tokens).map((part) =>
                  typeof part === "string" ? (
                    part
                  ) : (
                    <span key={part.key} className={wordClassName}>
                      {part.pieces.map((piece) =>
                        breakAfter?.has(Number(piece.key) + piece.text.length) ? (
                          <Fragment key={piece.key}>
                            {renderToken(piece.token, piece.text, piece.key)}
                            <wbr />
                          </Fragment>
                        ) : (
                          renderToken(piece.token, piece.text, piece.key)
                        ),
                      )}
                    </span>
                  ),
                )
              : tokens.map((token) =>
                  renderToken(token, token.content, `${token.offset}:${token.content}`),
                )}
            {ending}
          </span>
        ),
      )}
    </>
  );
}
