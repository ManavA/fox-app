import { createContext, use, type ComponentProps, type ReactNode } from "react";
import { useGT } from "gt-react";

import { createMarkdownRenderer } from "../chat/markdownRenderer";
import { FILE_MARKDOWN } from "../../markdown/wordsHast";
import { helpImage } from "./helpPages";

const textOf = (node: ReactNode): string =>
  Array.isArray(node)
    ? node.map(textOf).join("")
    : typeof node === "object" && node !== null && "props" in node
      ? textOf((node.props as { readonly children?: ReactNode }).children)
      : typeof node === "string" || typeof node === "number"
        ? String(node)
        : "";

/** The id that a link to a heading uses. */
const slugOf = (children: ReactNode) =>
  textOf(children)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .trim()
    .replace(/\s/gu, "-");

type OpenPage = (page: string, section: string | null) => void;
const OpenPageContext = createContext<OpenPage>(() => {});

function HelpLink({ href = "", children }: ComponentProps<"a">) {
  const openPage = use(OpenPageContext);
  const inside = /^(?:\.\/([\w-]+)\.md)?(?:#(.+))?$/u.exec(href);
  return inside ? (
    <a
      href={href}
      onClick={(event) => {
        event.preventDefault();
        openPage(inside[1] ?? "", inside[2] ?? null);
      }}
    >
      {children}
    </a>
  ) : (
    <a href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  );
}

const renderer = createMarkdownRenderer({
  markdown: {
    math: false,
    breaks: false,
    escapeHtml: true,
    insights: false,
    extensions: FILE_MARKDOWN,
  },
  components: {
    h2: ({ children }) => <h2 id={slugOf(children)}>{children}</h2>,
    h3: ({ children }) => <h3 id={slugOf(children)}>{children}</h3>,
    img: ({ src, alt }) => <img src={helpImage(src ?? "")} alt={alt ?? ""} />,
    a: ({ href, children }) => <HelpLink {...(href ? { href } : {})}>{children}</HelpLink>,
  },
  urlTransform: (url) => (/^(?:https?:|mailto:|#|\.\/)/u.test(url) ? url : ""),
});

export function HelpText({ text, onOpen }: { readonly text: string; readonly onOpen: OpenPage }) {
  const gt = useGT();
  const localizedText = text
    .replaceAll("Settings → Agents & accounts", () => `${gt`Settings`} → ${gt`Agents & accounts`}`)
    .replaceAll("**Agents & accounts**", () => `**${gt`Agents & accounts`}**`);
  return (
    <OpenPageContext value={onOpen}>
      <div className="chat-markdown w-full min-w-0 text-sm leading-relaxed text-foreground/90">
        {renderer.element(renderer.parse(localizedText))}
      </div>
    </OpenPageContext>
  );
}
