import {
  CHAT_ORGANIZATIONS,
  CHAT_SORTS,
  type ChatOrganization,
  type ChatSort,
  chatViewSwitches,
} from "@t3tools/client-runtime/state/chat-view";
import type { useMessages } from "gt-react";
import {
  ArrowDownUpIcon,
  CalendarDaysIcon,
  CircleDotIcon,
  EyeIcon,
  FolderTreeIcon,
  ListIcon,
  type LucideIcon,
} from "lucide-react";

import { ORGANIZE_COMMANDS, SORT_COMMANDS, SWITCH_COMMANDS } from "./chatViewLabels";
import type { ChatView } from "./useChatView";

const ICONS: Readonly<Record<ChatOrganization, LucideIcon>> = {
  status: CircleDotIcon,
  project: FolderTreeIcon,
  date: CalendarDaysIcon,
  list: ListIcon,
};
const WORDS: Readonly<Record<ChatOrganization | ChatSort, readonly string[]>> = {
  status: ["group by status", "agents by state", "needs you", "sidebar"],
  project: ["group by project", "project folders", "sidebar"],
  date: ["group by date", "today", "yesterday", "sidebar"],
  list: ["plain list", "no groups", "sidebar"],
  activity: ["sort by last activity", "newest"],
  created: ["sort by created"],
  name: ["sort by name", "alphabetical"],
  manual: ["sort by hand", "manual order", "drag"],
};

/** The choices of the View menu, for the command palette. The ones already on are left out. */
export function chatViewCommands(
  view: ChatView,
  m: ReturnType<typeof useMessages>,
  iconClassName: string,
) {
  const command = (
    value: string,
    title: string,
    searchTerms: readonly string[],
    Icon: LucideIcon,
    change: () => void,
  ) => ({
    kind: "action" as const,
    value: `action:chat-view-${value}`,
    title,
    searchTerms: [...searchTerms],
    icon: <Icon className={iconClassName} />,
    run: async () => change(),
  });
  return [
    ...CHAT_ORGANIZATIONS.filter((organization) => organization !== view.organization).map(
      (organization) =>
        command(
          organization,
          m(ORGANIZE_COMMANDS[organization]),
          WORDS[organization],
          ICONS[organization],
          () => view.organize(organization),
        ),
    ),
    ...CHAT_SORTS[view.organization]
      .filter((sort) => sort !== view.sort)
      .map((sort) =>
        command(`sort-${sort}`, m(SORT_COMMANDS[sort]), WORDS[sort], ArrowDownUpIcon, () =>
          view.sortBy(sort),
        ),
      ),
    ...chatViewSwitches(view.organization).map((key) => {
      const on = view.settings[key];
      return command(
        key,
        m(on ? SWITCH_COMMANDS[key].off : SWITCH_COMMANDS[key].on),
        ["sidebar", "chat list"],
        EyeIcon,
        () => view.toggle(key, !on),
      );
    }),
  ];
}
