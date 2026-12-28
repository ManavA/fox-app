import type { FileReadExcerpt } from "@t3tools/client-runtime/work-log/item-detail";
import {
  dotenvNameLine,
  sourceHighlightLanguage,
} from "@t3tools/client-runtime/highlighting-extensions";
import { Suspense } from "react";

import { useRenderedAppearance } from "../../hooks/useTheme";
import { RenderErrorBoundary } from "../RenderErrorBoundary";
import { HighlightedTokens } from "./HighlightedTokens";
import { useSyntaxVisibility } from "./useSyntaxVisibility";

export function FileReadStepPreview({ excerpt }: { readonly excerpt: FileReadExcerpt }) {
  const appearance = useRenderedAppearance();
  const { visible, observe } = useSyntaxVisibility();
  const language = sourceHighlightLanguage(excerpt.path);

  const code = excerpt.lines
    .slice(0, 4)
    .map((line) => {
      if (language === "dotenv") return dotenvNameLine(line);
      return line.length > 500 ? line.slice(0, 500) + "…" : line;
    })
    .join("\n");
  return (
    <div
      ref={language === "text" ? undefined : observe}
      data-file-read-preview=""
      dir="ltr"
      className="ms-7.5 mb-1 overflow-hidden whitespace-pre font-mono text-(length:--font-size-code,var(--text-xs)) leading-normal text-foreground"
    >
      {visible ? (
        <RenderErrorBoundary fallback={code} resetKeys={[code, language]}>
          <Suspense fallback={code}>
            <HighlightedTokens code={code} language={language} theme={appearance} />
          </Suspense>
        </RenderErrorBoundary>
      ) : (
        code
      )}
    </div>
  );
}
