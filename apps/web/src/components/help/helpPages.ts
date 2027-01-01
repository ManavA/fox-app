const TEXTS = import.meta.glob<string>(
  // The page "cursor" only sends old links on to Grok Build.
  ["../../../../../docs/user/*.md", "!../../../../../docs/user/cursor.md"],
  {
    query: "?raw",
    import: "default",
    eager: true,
  },
);
const IMAGES = import.meta.glob<string>("../../../../../docs/user/images/*", {
  query: "?url",
  import: "default",
  eager: true,
});

export interface HelpPage {
  readonly id: string;
  readonly title: string;
  readonly text: string;
  /** The part of the guide that lists it, or null for the first page. */
  readonly part: string | null;
}

const idOf = (path: string) => path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/u, "");

export function readHelpPage(id: string, source: string): Omit<HelpPage, "part"> {
  const text = source.replace(/^---\n[\s\S]*?\n---\n/u, "").trim();
  return { id, text, title: (/^# (.+)$/mu.exec(text)?.[1] ?? id).replaceAll("`", "") };
}

/** Pages in the order in which the first page lists them, each with the heading above it. */
export function orderHelpPages(
  pages: ReadonlyArray<Omit<HelpPage, "part">>,
): ReadonlyArray<HelpPage> {
  const places = new Map<string, { readonly at: number; readonly part: string }>();
  let part = "";
  for (const line of pages.find(({ id }) => id === "README")?.text.split("\n") ?? []) {
    part = /^### (.+)$/u.exec(line)?.[1] ?? part;
    const id = /^- \[[^\]]*\]\(\.\/([^)]+)\.md\)/u.exec(line)?.[1];
    if (id && !places.has(id)) places.set(id, { at: places.size, part });
  }
  const at = (id: string) => (id === "README" ? -1 : (places.get(id)?.at ?? places.size));
  return pages
    .map((page) => ({ ...page, part: places.get(page.id)?.part ?? null }))
    .toSorted((a, b) => at(a.id) - at(b.id) || a.title.localeCompare(b.title));
}

/** The user guide, first page first. It is a large text, so only opened help loads this module. */
export const HELP_PAGES: ReadonlyArray<HelpPage> = orderHelpPages(
  Object.entries(TEXTS).map(([path, source]) => readHelpPage(idOf(path), source)),
);

export const helpImage = (source: string): string | undefined =>
  IMAGES[`../../../../../docs/user/images/${source.slice(source.lastIndexOf("/") + 1)}`];
