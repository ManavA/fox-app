import { useNavigate } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import { ChartNoAxesColumnIcon, FolderPlusIcon, ListChecksIcon, SearchIcon } from "lucide-react";

import { openCommandPalette } from "../../commandPaletteBus";
import { usePrimaryEnvironmentId } from "../../state/environments";
import {
  filterCommandPaletteGroups,
  ITEM_ICON_CLASS,
  type CommandPaletteActionItem,
} from "../CommandPalette.logic";
import { useCommandPaletteEverydayItems } from "../CommandPaletteEverydayItems";
import { useCommandPaletteSettingsItems } from "../CommandPaletteSettingsItems";
import { withEverydayWords } from "../everydayWords";

const PER_GROUP = 3;
const NOTHING: ReadonlyArray<CommandPaletteActionItem> = [];
const runNow = (run: () => void) => run();

/** Actions and settings for the search of the side list, with the words and order of the palette. */
export function useMoreSearchResults(query: string): ReadonlyArray<CommandPaletteActionItem> {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const asked = query.trim();
  const everyday = useCommandPaletteEverydayItems(runNow, asked !== "");
  const settings = useCommandPaletteSettingsItems(asked !== "");
  if (asked === "") return NOTHING;
  const actions: CommandPaletteActionItem[] = [
    ...everyday,
    {
      kind: "action",
      value: "action:usage",
      searchTerms: ["usage", "tokens", "limits"],
      title: gt`Open usage`,
      icon: <ChartNoAxesColumnIcon className={ITEM_ICON_CLASS} />,
      run: () => navigate({ to: "/usage" }),
    },
    {
      kind: "action",
      value: "action:add-project",
      searchTerms: ["add project", "folder", "clone", "repository"],
      title: gt`Add project`,
      icon: <FolderPlusIcon className={ITEM_ICON_CLASS} />,
      run: async () => openCommandPalette({ open: "add-project" }),
    },
    ...(primaryEnvironmentId === null
      ? []
      : [
          {
            kind: "action",
            value: "action:setup",
            searchTerms: ["setup", "set up", "welcome", "tour"],
            title: gt`Open setup`,
            icon: <ListChecksIcon className={ITEM_ICON_CLASS} />,
            run: () => navigate({ to: "/welcome", hash: `agents:${primaryEnvironmentId}` }),
          } satisfies CommandPaletteActionItem,
        ]),
  ];
  const groups = filterCommandPaletteGroups(
    {
      activeGroups: [
        {
          value: "actions",
          label: "",
          items: actions.map((item) => withEverydayWords(item, item.value)),
        },
      ],
      query: asked,
      isInSubmenu: false,
      projectSearchItems: [],
      settingsSearchItems: settings,
      threadSearchItems: [],
    },
    m,
  );
  return [
    ...groups.flatMap(({ items }) =>
      items
        .flatMap((item) => (item.kind === "action" && !item.secondary ? [item] : []))
        .slice(0, PER_GROUP)
        .map((item) =>
          item.value.startsWith("setting:")
            ? { ...item, title: gt`Settings: ${{ name: String(item.title) }}` }
            : item,
        ),
    ),
    {
      kind: "action",
      value: "action:search-everywhere",
      searchTerms: [],
      title: gt`Search everywhere`,
      icon: <SearchIcon className={ITEM_ICON_CLASS} />,
      run: async () => openCommandPalette({ query: asked }),
    },
  ];
}
