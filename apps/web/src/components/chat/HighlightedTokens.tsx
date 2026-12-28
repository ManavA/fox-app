import {
  applySyntaxOverlays,
  type SyntaxOverlay,
} from "@t3tools/client-runtime/work-log/command-syntax";
import { use, type CSSProperties } from "react";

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

/** Suspends during grammar loading; use plain text as the Suspense fallback. */
export function HighlightedTokens({
  code,
  language,
  embedded = NO_EMBEDDED_SCRIPTS,
  overlays = NO_OVERLAYS,
  theme,
  wordClassName,
}: {
  code: string;
  language: string;
  embedded?: ReadonlyArray<EmbeddedScript>;
  overlays?: ReadonlyArray<SyntaxOverlay>;
  theme: "light" | "dark";
  wordClassName?: string;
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
  if (tokens.reduce((count, line) => count + line.length, 0) > MAX_TOKEN_SPANS) return code;
  const lines = keyedLines(code, tokens);

  // The compiler requires JSX to recognize this component; `use` alone does not suffice.
  return (
    <>
      {lines.map(({ key, tokens, ending }) => (
        <span key={key}>
          {wordClassName
            ? wordsOf(tokens).map((part) =>
                typeof part === "string" ? (
                  part
                ) : (
                  <span key={part.key} className={wordClassName}>
                    {part.pieces.map((piece) => (
                      <span key={piece.key} style={syntaxTokenStyle(piece.token)}>
                        {piece.text}
                      </span>
                    ))}
                  </span>
                ),
              )
            : tokens.map((token) => (
                <span key={`${token.offset}:${token.content}`} style={syntaxTokenStyle(token)}>
                  {token.content}
                </span>
              ))}
          {ending}
        </span>
      ))}
    </>
  );
}
