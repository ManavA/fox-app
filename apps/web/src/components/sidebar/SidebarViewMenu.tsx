import {
  CHAT_ORGANIZATIONS,
  CHAT_SORTS,
  type ChatOrganization,
  type ChatSort,
  chatViewSwitches,
} from "@t3tools/client-runtime/state/chat-view";
import { useGT, useMessages } from "gt-react";
import { SlidersHorizontalIcon } from "lucide-react";

import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { ORGANIZATION_LABELS, SORT_LABELS, SWITCH_LABELS } from "./chatViewLabels";
import { SidebarHeaderIconButton } from "./SidebarThreadHeader";
import type { ChatView } from "./useChatView";

export function SidebarViewMenu({ view }: { readonly view: ChatView }) {
  const gt = useGT();
  const m = useMessages();
  return (
    <Menu>
      <MenuTrigger
        render={
          <SidebarHeaderIconButton
            label={gt({ context: "button: how the chat list looks" })`View`}
            tooltip={gt`Organize chats`}
            data-look-text-control=""
          />
        }
      >
        <SlidersHorizontalIcon className="size-4 app-terminal-look:hidden" />
        <span aria-hidden className="hidden app-terminal-look:inline">
          {gt({ context: "button: how the chat list looks" })`View`}
        </span>
      </MenuTrigger>
      <MenuPopup align="end" className="min-w-56">
        <MenuRadioGroup
          value={view.organization}
          onValueChange={(value) => view.organize(value as ChatOrganization)}
        >
          <MenuGroupLabel>{gt`Organize by`}</MenuGroupLabel>
          {CHAT_ORGANIZATIONS.map((organization) => (
            <MenuRadioItem key={organization} value={organization} closeOnClick={false}>
              {m(ORGANIZATION_LABELS[organization])}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
        <MenuSeparator />
        <MenuRadioGroup value={view.sort} onValueChange={(value) => view.sortBy(value as ChatSort)}>
          <MenuGroupLabel>{gt`Sort by`}</MenuGroupLabel>
          {CHAT_SORTS[view.organization].map((sort) => (
            <MenuRadioItem key={sort} value={sort} closeOnClick={false}>
              {m(SORT_LABELS[sort])}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
        <MenuSeparator />
        <MenuGroup>
          <MenuGroupLabel>{gt({
            context: "menu heading: what the list shows",
          })`Show`}</MenuGroupLabel>
          {chatViewSwitches(view.organization).map((key) => (
            <MenuCheckboxItem
              key={key}
              variant="switch"
              closeOnClick={false}
              checked={view.settings[key]}
              onCheckedChange={(on) => view.toggle(key, on)}
            >
              {m(SWITCH_LABELS[key])}
            </MenuCheckboxItem>
          ))}
        </MenuGroup>
        {view.changed ? (
          <>
            <MenuSeparator />
            <MenuItem onClick={view.reset}>{gt`Reset to default`}</MenuItem>
          </>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}
