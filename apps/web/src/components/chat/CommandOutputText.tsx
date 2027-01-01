import { useSyntaxVisibility } from "./useSyntaxVisibility";
import { commandOutputHighlight } from "@t3tools/client-runtime/work-log/command-output-highlight";
import { TERMINAL_PALETTES, terminalOutputSpans } from "@t3tools/shared/terminalOutput";
import { Suspense, useDeferredValue, type ReactNode } from "react";

import { useRenderedAppearance } from "../../hooks/useTheme";
import { useCodePalette } from "../../lib/codeThemes";
import { RenderErrorBoundary } from "../RenderErrorBoundary";
import { HighlightedTokens } from "./HighlightedTokens";

export function CommandOutputText({
  text,
  command,
  inference = true,
}: {
  readonly text: string;
  readonly command?: string | undefined;
  readonly inference?: boolean;
}) {
  const appearance = useRenderedAppearance();
  const palette = useCodePalette(appearance);
  const { visible, observe } = useSyntaxVisibility();
  const deferredText = useDeferredValue(inference && visible ? text : "", "");

  if (/[\x1b\u009b]/u.test(text)) {
    return terminalOutputSpans(
      text.replaceAll("\u009b", "\x1b["),
      TERMINAL_PALETTES[appearance],
    ).map((span, index) =>
      span.style === null ? (
        span.text
      ) : (
        // oxlint-disable-next-line react/no-array-index-key -- ANSI spans are rebuilt in source order
        <span key={index} style={span.style}>
          {span.text}
        </span>
      ),
    );
  }
  const highlight =
    inference && deferredText === text ? commandOutputHighlight(text, command) : null;
  if (!highlight) return inference ? <span ref={observe}>{text}</span> : text;
  if (highlight.kind === "syntax") {
    return (
      <span ref={observe}>
        <RenderErrorBoundary fallback={text} resetKeys={[text, highlight.language]}>
          <Suspense fallback={text}>
            <HighlightedTokens code={text} language={highlight.language} theme={appearance} />
          </Suspense>
        </RenderErrorBoundary>
      </span>
    );
  }

  const colors = {
    heading: palette.heading,
    path: palette.path,
    number: palette.number,
    info: palette.type,
    error: palette.removed,
    warning: palette.attribute,
    success: palette.added,
  };
  const parts: ReactNode[] = [];
  let offset = 0;
  for (const { start, end, role } of highlight.ranges) {
    if (offset < start) parts.push(text.slice(offset, start));
    parts.push(
      <span key={start} style={{ color: colors[role] }}>
        {text.slice(start, end)}
      </span>,
    );
    offset = end;
  }
  if (offset < text.length) parts.push(text.slice(offset));
  return <span ref={observe}>{parts}</span>;
}
