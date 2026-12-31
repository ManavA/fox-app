import type { AskDoc, AskKind } from "@t3tools/client-runtime/ask";

import type { CommandPaletteActionItem, CommandPaletteSubmenuItem } from "../CommandPalette.logic";

type Item = CommandPaletteActionItem | CommandPaletteSubmenuItem;

export const itemName = (item: Item) =>
  item.searchTitle ?? (typeof item.title === "string" ? item.title : (item.searchTerms[0] ?? ""));

export function askDocOf(item: Item, kind: AskKind): AskDoc {
  return {
    id: item.value,
    kind,
    title: itemName(item),
    // The section a setting sits in says less about it than its other names do.
    names: item.searchTerms.filter((name) => name !== item.description),
    ...(item.secondary ? { minor: true } : {}),
    ...(typeof item.description === "string" ? { text: item.description } : {}),
  };
}
export const askDocsOf = (items: ReadonlyArray<Item>, kind: AskKind) =>
  items.map((item) => askDocOf(item, kind));

export const threadDocOf = (item: Item): AskDoc => ({
  id: item.value,
  kind: "chat",
  title: itemName(item),
  ...(item.threadSearch?.projectTitle ? { text: item.threadSearch.projectTitle } : {}),
});
