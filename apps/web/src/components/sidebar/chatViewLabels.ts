import type {
  ChatDateGroup,
  ChatOrganization,
  ChatSort,
  ChatViewSwitch,
} from "@t3tools/client-runtime/state/chat-view";
import { type Msg, msg } from "gt-react";

type Labels<K extends string> = Readonly<Record<K, string | Msg>>;

export const ORGANIZATION_LABELS: Labels<ChatOrganization> = {
  status: msg("Status"),
  project: msg("Project"),
  date: msg("Date"),
  list: msg("One list"),
};
export const SORT_LABELS: Labels<ChatSort> = {
  activity: msg("Last activity"),
  created: msg("Created"),
  name: msg("Name"),
  manual: msg("By hand"),
};
export const SWITCH_LABELS: Labels<ChatViewSwitch> = {
  sidebarShowFinished: msg("Finished chats"),
  sidebarShowHelpers: msg("Helper agents"),
  sidebarShowEmptyProjects: msg("Projects without chats"),
  boringSidebarMultilineRows: msg("Two lines per chat"),
};
export const DATE_LABELS: Labels<ChatDateGroup> = {
  today: msg("Today"),
  yesterday: msg("Yesterday"),
  week: msg("Last 7 days"),
  older: msg("Older"),
};
export const ORGANIZE_COMMANDS: Labels<ChatOrganization> = {
  status: msg("Group chats by status"),
  project: msg("Group chats by project"),
  date: msg("Group chats by date"),
  list: msg("Show chats in one list"),
};
export const SORT_COMMANDS: Labels<ChatSort> = {
  activity: msg("Sort chats by last activity"),
  created: msg("Sort chats by creation date"),
  name: msg("Sort chats by name"),
  manual: msg("Sort chats by hand"),
};
export const SWITCH_COMMANDS: Readonly<
  Record<ChatViewSwitch, { readonly on: string | Msg; readonly off: string | Msg }>
> = {
  sidebarShowFinished: { on: msg("Show finished chats"), off: msg("Hide finished chats") },
  sidebarShowHelpers: {
    on: msg("Show helper agents"),
    off: msg("Hide helper agents"),
  },
  sidebarShowEmptyProjects: {
    on: msg("Show projects without chats"),
    off: msg("Hide projects without chats"),
  },
  boringSidebarMultilineRows: {
    on: msg("Show two lines per chat"),
    off: msg("Show one line per chat"),
  },
};
