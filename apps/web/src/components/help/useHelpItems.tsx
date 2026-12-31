import { useNavigate, useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { CircleHelpIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { ITEM_ICON_CLASS, type CommandPaletteActionItem } from "../CommandPalette.logic";
import type { HelpPage } from "./helpPages";
import { helpPageFor, searchHelp } from "./helpSearch";

const SHOWN = 5;
// The compiler of React skips a hook that holds an import of its own.
const loadGuide = () => import("./helpPages");

/** Opens help at the page about what is on the screen. */
export function useOpenHelp() {
  const navigate = useNavigate();
  const router = useRouter();
  return (page?: string) =>
    navigate({
      to: "/help",
      search: { page: page ?? helpPageFor(router.state.location.pathname) },
    });
}

/** Help pages with the typed words. The guide loads with the first search, not with the app. */
export function useHelpItems(query: string): CommandPaletteActionItem[] {
  const gt = useGT();
  const openHelp = useOpenHelp();
  const [pages, setPages] = useState<ReadonlyArray<HelpPage>>([]);
  const wanted = query.trim().length >= 3 && !/^[~/.>]/u.test(query.trim());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the user guide once a search needs it
  useEffect(() => {
    if (!wanted) return;
    let active = true;
    void loadGuide().then(
      ({ HELP_PAGES }) => active && setPages(HELP_PAGES),
      () => undefined,
    );
    return () => {
      active = false;
    };
  }, [wanted]);
  if (!wanted) return [];
  return searchHelp(pages, query)
    .slice(0, SHOWN)
    .map(({ page, line }) => ({
      kind: "action",
      value: `help:${page.id}`,
      searchTerms: [query],
      title: page.title,
      description: line ?? gt`Help`,
      icon: <CircleHelpIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        await openHelp(page.id);
      },
    }));
}
