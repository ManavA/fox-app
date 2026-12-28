import { guessFenceLanguage } from "@t3tools/client-runtime/code-language";
import { useMemo } from "react";

import { resolveHighlightLanguage } from "../../lib/highlightLanguage";
import { highlightCode, type HighlightedLines, type HighlightScheme } from "../../lib/highlights";

export function useMarkdownCodeHighlight(input: {
  readonly code: string;
  readonly enabled: boolean;
  readonly language: string | null | undefined;
  readonly theme: HighlightScheme;
}): HighlightedLines | null {
  const { code, enabled, theme } = input;
  const language = input.language?.trim();
  return useMemo(
    () =>
      enabled
        ? highlightCode(
            code,
            resolveHighlightLanguage({ language: language || guessFenceLanguage(code) || "text" }),
            theme,
          )
        : null,
    [code, enabled, language, theme],
  );
}
