import { ChatDetail } from "@t3tools/contracts/settings";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg, T, useGT, useMessages } from "gt-react";
import { ListTreeIcon } from "lucide-react";

import { setChatDetail, useChatDetailPreference } from "../../chatDetailStore";
import { useClientSettings } from "../../hooks/useSettings";
import { toggleTerminalView, useTerminalView } from "../../terminalViewStore";
import { CHAT_DETAIL_LABELS } from "./chatDetailLabels";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Button } from "../ui/button";
import {
  Menu,
  MenuCheckboxItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "../ui/menu";

const CHAT_DETAIL_DESCRIPTIONS = {
  brief: msg("Steps folded in one line"),
  normal: msg("All steps in order, open"),
  everything: msg("Steps, thinking and all output"),
} as const;

/** Chooses how much of the agent's work this chat shows. */
export function ChatDetailMenu({
  threadRef,
  shortcut,
  iconOnly,
}: {
  threadRef: ScopedThreadRef;
  shortcut: string | null;
  iconOnly: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const detail = useChatDetailPreference(scopedThreadKey(threadRef)).detail;
  const terminal = useClientSettings((settings) => settings.look === "terminal");
  const terminalView = useTerminalView(threadRef);
  const label = gt`Chat detail: ${{ level: m(CHAT_DETAIL_LABELS[detail]) }}`;
  return (
    <Menu>
      <SharedTooltipTrigger
        label={label}
        render={
          <MenuTrigger
            render={
              <Button
                type="button"
                data-tour="detail"
                data-quiet-chat-header
                variant="ghost"
                size="sm"
              />
            }
            aria-description={shortcut ?? undefined}
            aria-label={label}
          />
        }
      >
        <ListTreeIcon />
        {iconOnly ? null : (
          <span aria-hidden className="max-[1200px]:hidden @max-lg/chat-header:hidden">
            {m(CHAT_DETAIL_LABELS[detail])}
          </span>
        )}
      </SharedTooltipTrigger>
      <MenuPopup align="end" className="max-w-72">
        <>
          {terminal ? null : (
            <>
              <p className="px-2 py-1 text-xs text-muted-foreground">
                <T>Applies to the whole chat, also earlier messages.</T>
              </p>
              {shortcut ? (
                <kbd className="px-2 text-xs text-muted-foreground pointer-coarse:hidden @min-lg/chat-header:hidden">
                  {shortcut}
                </kbd>
              ) : null}
            </>
          )}
          <MenuRadioGroup
            aria-label={gt`Chat detail`}
            value={detail}
            onValueChange={(next: ChatDetail) => setChatDetail(threadRef, next)}
          >
            {ChatDetail.literals.map((level) => (
              <MenuRadioItem key={level} value={level} closeOnClick>
                <span className="flex items-center gap-3">
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span>{m(CHAT_DETAIL_LABELS[level])}</span>
                    {terminal ? null : (
                      <span className="text-muted-foreground text-xs">
                        {m(CHAT_DETAIL_DESCRIPTIONS[level])}
                      </span>
                    )}
                  </span>
                  <MenuRadioItemIndicator />
                </span>
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
          {terminal ? null : (
            <>
              <MenuSeparator />
              <MenuSub>
                <MenuSubTrigger>
                  <T>More</T>
                </MenuSubTrigger>
                <MenuSubPopup>
                  <MenuCheckboxItem
                    checked={terminalView}
                    onCheckedChange={() => toggleTerminalView(threadRef)}
                    closeOnClick
                  >
                    <T>Terminal view</T>
                  </MenuCheckboxItem>
                </MenuSubPopup>
              </MenuSub>
            </>
          )}
        </>
      </MenuPopup>
    </Menu>
  );
}
