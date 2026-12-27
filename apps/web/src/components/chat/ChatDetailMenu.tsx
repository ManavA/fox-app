import { ChatDetail } from "@t3tools/contracts/settings";
import { msg, useGT, useMessages } from "gt-react";
import { ListTreeIcon } from "lucide-react";

import {
  getClientSettings,
  persistClientSettingsPatch,
  useClientSettings,
} from "../../hooks/useSettings";
import { Button } from "../ui/button";
import {
  Menu,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuTrigger,
} from "../ui/menu";

export const CHAT_DETAIL_LABELS = {
  brief: msg({ context: "how much of the agent's work a chat shows" })`Brief`,
  normal: msg({ context: "how much of the agent's work a chat shows" })`Normal`,
  everything: msg({ context: "how much of the agent's work a chat shows" })`Everything`,
} as const;

const CHAT_DETAIL_DESCRIPTIONS = {
  brief: msg("Steps folded into short summaries"),
  normal: msg("Thinking and each step, with short output"),
  everything: msg("All thinking, inputs and output, opened"),
} as const;

export function cycleChatDetail(): void {
  const levels = ChatDetail.literals;
  const index = levels.indexOf(getClientSettings().chatDetail);
  persistClientSettingsPatch({ chatDetail: levels[(index + 1) % levels.length]! });
}

/** Chooses how much of the agent's work every chat shows. */
export function ChatDetailMenu() {
  const gt = useGT();
  const m = useMessages();
  const detail = useClientSettings((settings) => settings.chatDetail);
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label={gt`Chat detail: ${{ level: m(CHAT_DETAIL_LABELS[detail]) }}`}
          />
        }
      >
        <ListTreeIcon />
        <span aria-hidden className="@max-2xl:hidden">
          {m(CHAT_DETAIL_LABELS[detail])}
        </span>
      </MenuTrigger>
      <MenuPopup align="end" className="max-w-72">
        <MenuRadioGroup
          aria-label={gt`Chat detail`}
          value={detail}
          onValueChange={(next: ChatDetail) => persistClientSettingsPatch({ chatDetail: next })}
        >
          {ChatDetail.literals.map((level) => (
            <MenuRadioItem key={level} value={level} closeOnClick>
              <span className="flex items-center gap-3">
                <span className="flex min-w-0 flex-1 flex-col">
                  <span>{m(CHAT_DETAIL_LABELS[level])}</span>
                  <span className="text-muted-foreground text-xs">
                    {m(CHAT_DETAIL_DESCRIPTIONS[level])}
                  </span>
                </span>
                <MenuRadioItemIndicator />
              </span>
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
}
