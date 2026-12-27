import { FileDiff } from "@pierre/diffs/react";
import { useMessages } from "gt-react";

import { useRenderedAppearance } from "~/hooks/useTheme";
import { useClientSettings } from "~/hooks/useSettings";
import { getRenderablePatch, useDiffThemeName } from "~/lib/diffRendering";
import { PREFERRED_HIGHLIGHTER } from "~/lib/syntaxHighlighting";

import { DIFF_VIEW_UNSAFE_CSS } from "../diffs/StyledDiffCodeView";

const INLINE_DIFF_CSS = `${DIFF_VIEW_UNSAFE_CSS}
:host { --diffs-line-height: 1.5; }
[data-diffs-header] { display: none; }
[data-code]::-webkit-scrollbar-thumb { background-color: var(--diffs-bg-context); }`;

/** A patch drawn in the chat: coloured code, tinted lines and marked words. */
export default function InlineDiff({
  patch,
  fallback,
}: {
  patch: string;
  fallback: React.ReactNode;
}) {
  const appearance = useRenderedAppearance();
  const theme = useDiffThemeName(appearance);
  const wrap = useClientSettings((settings) => settings.wordWrap);
  const messages = useMessages();
  const parsed = getRenderablePatch(
    patch,
    "chat-inline",
    { compactPartialHunkOffsets: true },
    messages,
  );
  if (parsed?.kind !== "files" || parsed.files.every((file) => file.hunks.length === 0)) {
    return fallback;
  }
  return parsed.files.map((file) => (
    <FileDiff
      key={file.cacheKey ?? file.name}
      fileDiff={file}
      options={{
        diffStyle: "unified",
        lineDiffType: "word",
        overflow: wrap ? "wrap" : "scroll",
        theme,
        themeType: appearance,
        preferredHighlighter: PREFERRED_HIGHLIGHTER,
        hunkSeparators: "simple",
        unsafeCSS: INLINE_DIFF_CSS,
      }}
    />
  ));
}
