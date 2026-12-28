import type { MarkdownExtensions } from "../../markdown/wordsHast";
import ChatMarkdown from "../ChatMarkdown";

const INLINE_AGENT_MARKDOWN: MarkdownExtensions = {
  preview: { fallback: "", maxLength: 2_048, formatting: true },
  githubEmoji: true,
};

export function AgentInlineMarkdown({ text }: { text: string }) {
  if (!/[#*`_[~:•\\<]/u.test(text) || text.length > 8_192) return text;
  return (
    <ChatMarkdown
      inline
      agent
      text={text}
      cwd={undefined}
      parseRawHtml={false}
      extensions={INLINE_AGENT_MARKDOWN}
    />
  );
}
