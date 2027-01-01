import { expect, it } from "vite-plus/test";

import { HELP_PAGES, orderHelpPages, readHelpPage } from "./helpPages";
import { helpPageFor, searchHelp } from "./helpSearch";

it("finds pages by title first, then by heading, then by text", () => {
  const pages = [
    readHelpPage("a", "---\nslug: a\n---\n# Diffs\n\n- Undo a change with **Revert**."),
    readHelpPage("b", "# Chats\n\n## Revert a chat\n\ntext"),
    readHelpPage("c", "# Revert\n\ntext"),
  ].map((page) => ({ ...page, part: null }));
  expect(searchHelp(pages, "revert").map(({ page, line }) => [page.id, line])).toEqual([
    ["c", null],
    ["b", "Revert a chat"],
    ["a", "Undo a change with Revert."],
  ]);
  expect(searchHelp(pages, " ")).toEqual([]);
});

it("has a page for each place that asks for one, and no link that leads nowhere", () => {
  const ids = new Set(HELP_PAGES.map(({ id }) => id));
  for (const path of [
    "/settings/appearance",
    "/settings/providers",
    "/usage",
    "/memory",
    "/scheduled-tasks",
    "/draft/x",
    "/",
  ]) {
    expect(ids).toContain(helpPageFor(path));
  }
  const broken = HELP_PAGES.flatMap(({ id, text }) =>
    Array.from(text.matchAll(/\]\(\.\/([\w-]+)\.md/gu), (match) => match[1]!)
      .filter((target) => !ids.has(target))
      .map((target) => `${id} -> ${target}`),
  );
  expect(broken).toEqual([]);
});

it("lists the pages as the first page does, and those it leaves out last", () => {
  const pages = orderHelpPages([
    readHelpPage("a", "# Alpha"),
    readHelpPage("b", "# Command `b`"),
    readHelpPage("c", "# Chats"),
    readHelpPage(
      "README",
      "# Guide\n\n### First\n\n- [Chats](./c.md): x\n\n### Later\n\n- [B](./b.md): x",
    ),
  ]);
  expect(pages.map(({ title, part }) => [title, part])).toEqual([
    ["Guide", null],
    ["Chats", "First"],
    ["Command b", "Later"],
    ["Alpha", null],
  ]);
  expect(HELP_PAGES.filter(({ part }) => part === null).map(({ id }) => id)).toEqual(["README"]);
});
