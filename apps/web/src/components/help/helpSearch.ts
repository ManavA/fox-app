import type { HelpPage } from "./helpPages";

export interface HelpMatch {
  readonly page: HelpPage;
  /** The first line that has the words, or null when the title has them. */
  readonly line: string | null;
}

const plain = (line: string) =>
  line
    .replace(/\]\([^)]*\)/gu, "")
    .replace(/^\s*(?:[-*+>]|\d+\.|!(?=\[))\s*/u, "")
    .replace(/[*`#|[\]]/gu, "")
    .trim();

/** Pages that have every word: in the title first, then in a heading, then in the text. */
export function searchHelp(
  pages: ReadonlyArray<HelpPage>,
  query: string,
): ReadonlyArray<HelpMatch> {
  const words = query.toLowerCase().split(/\s+/u).filter(Boolean);
  if (words.length === 0) return [];
  const has = (text: string) => {
    const lower = text.toLowerCase();
    return words.every((word) => lower.includes(word));
  };
  return pages
    .flatMap((page) => {
      if (has(page.title)) return [{ page, line: null, rank: 0 }];
      if (!has(page.text)) return [];
      const lines = page.text.split("\n");
      const heading = lines.find((line) => line.startsWith("##") && has(line));
      const line = heading ?? lines.find(has);
      return [{ page, line: line ? plain(line) : null, rank: heading ? 1 : line ? 2 : 3 }];
    })
    .toSorted((a, b) => a.rank - b.rank)
    .map(({ page, line }) => ({ page, line }));
}

const PAGE_HELP: ReadonlyArray<readonly [RegExp, string]> = [
  [/^\/settings\/appearance/u, "appearance"],
  [/^\/settings\/(providers|agents)/u, "providers-codex"],
  [/^\/settings\/keybindings/u, "keybindings"],
  [/^\/settings\/(connections|environments)/u, "remote-access"],
  [/^\/settings\/(projects|project-defaults)/u, "project-settings"],
  [/^\/settings\/(tools|mcp)/u, "tools"],
  [/^\/settings\/voice/u, "voice-input"],
  [/^\/settings\/source-control/u, "source-control"],
  [/^\/usage/u, "usage"],
  [/^\/memory/u, "memory"],
  [/^\/scheduled-tasks/u, "scheduled-tasks"],
  [/^\/(pull-requests|issues)/u, "source-control"],
  [/^\/workflows/u, "workflows"],
  [/^\/draft\//u, "composer"],
];

/** The page that explains what was open when the person asked for help. */
export const helpPageFor = (pathname: string): string =>
  PAGE_HELP.find(([pattern]) => pattern.test(pathname))?.[1] ?? "README";
