import { AGENT_TERMINAL_ID } from "@t3tools/contracts/terminal";
import { useChatRightPanelStore, useWorkspaceRightPanel } from "./ChatRightPanelContext";
import { threadRuntimeCanArchive } from "@t3tools/client-runtime/state/models";
import { ChatDetail } from "@t3tools/contracts/settings";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg, T, useGT, useMessages } from "gt-react";
import { EllipsisIcon, ListTreeIcon } from "lucide-react";

import {
  getClientSettings,
  persistClientSettingsPatch,
  useClientSettings,
} from "../../hooks/useSettings";
import { toggleTerminalView, useTerminalView } from "../../terminalViewStore";
import { useAgentTerminal, useCanContinueInTerminal } from "../../state/agentTerminal";
import { useQuietThreadShell } from "../../state/entities";
import { Button } from "../ui/button";
import {
  Menu,
  MenuCheckboxItem,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";

export const CHAT_DETAIL_LABELS = {
  brief: msg({ context: "how much of the agent's work a chat shows" })`Brief`,
  normal: msg({ context: "how much of the agent's work a chat shows" })`Normal`,
  everything: msg({ context: "how much of the agent's work a chat shows" })`Everything`,
} as const;

const CHAT_DETAIL_DESCRIPTIONS = {
  brief: msg("Steps folded into short summaries"),
  normal: msg("Recent steps and live output"),
  everything: msg("All thinking, inputs and output, opened"),
} as const;

export function cycleChatDetail(): void {
  const { look, chatDetail } = getClientSettings();
  if (look === "terminal") return;
  const levels = ChatDetail.literals;
  const index = levels.indexOf(chatDetail);
  persistClientSettingsPatch({ chatDetail: levels[(index + 1) % levels.length]! });
}

/** Chooses how much of the agent's work every chat shows. */
export function ChatDetailMenu({
  threadRef,
  shortcut,
}: {
  threadRef: ScopedThreadRef;
  shortcut: string | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const detail = useClientSettings((settings) => settings.chatDetail);
  const terminal = useClientSettings((settings) => settings.look === "terminal");
  const terminalView = useTerminalView(threadRef);
  const thread = useQuietThreadShell(threadRef);
  const canContinue = useCanContinueInTerminal(threadRef.environmentId, thread);
  if (terminal && !canContinue) return null;
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            type="button"
            data-quiet-chat-header
            variant="ghost"
            size="sm"
            aria-description={terminal ? undefined : (shortcut ?? undefined)}
            aria-label={
              terminal ? gt`Chat actions` : gt`Detail: ${{ level: m(CHAT_DETAIL_LABELS[detail]) }}`
            }
          />
        }
      >
        {terminal ? (
          <EllipsisIcon />
        ) : (
          <>
            <ListTreeIcon />
            <span aria-hidden className="@max-lg/chat-header:hidden">
              {m(CHAT_DETAIL_LABELS[detail])}
            </span>
            {shortcut ? (
              <kbd className="text-xs text-muted-foreground @max-lg/chat-header:hidden">
                {shortcut}
              </kbd>
            ) : null}
          </>
        )}
      </MenuTrigger>
      <MenuPopup align="end" className="max-w-72">
        {terminal ? null : (
          <>
            <p className="px-2 py-1 text-xs text-muted-foreground">
              <T>Applies to the whole chat, also earlier messages.</T>
            </p>
            {shortcut ? (
              <kbd className="px-2 text-xs text-muted-foreground @min-lg/chat-header:hidden">
                {shortcut}
              </kbd>
            ) : null}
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
            <MenuSeparator />
            <MenuCheckboxItem
              checked={terminalView}
              onCheckedChange={() => toggleTerminalView(threadRef)}
              closeOnClick
            >
              <span className="flex min-w-0 flex-col">
                <span>
                  <T>Terminal view</T>
                </span>
                <span className="text-muted-foreground text-xs">
                  <T>This thread as a full terminal transcript</T>
                </span>
              </span>
            </MenuCheckboxItem>
          </>
        )}
        {canContinue && thread ? (
          <ContinueInProgramItem threadRef={threadRef} thread={thread} />
        ) : null}
      </MenuPopup>
    </Menu>
  );
}

/** Hands the thread to the agent's own program. Only one of the two writes to the session at a time. */
function ContinueInProgramItem({
  threadRef,
  thread,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly thread: NonNullable<ReturnType<typeof useQuietThreadShell>>;
}) {
  const { continueInTerminal } = useAgentTerminal();
  const workspace = useWorkspaceRightPanel();
  const panels = useChatRightPanelStore();
  const working = !threadRuntimeCanArchive(thread.runtime);
  return (
    <MenuItem
      disabled={working || thread.activeProviderThreadId === null}
      onClick={() =>
        void continueInTerminal(
          threadRef,
          workspace === null
            ? undefined
            : (ref) => {
                panels.getState().openTerminal(ref, AGENT_TERMINAL_ID);
                workspace.showAgentTerminal(AGENT_TERMINAL_ID);
              },
        )
      }
    >
      <span className="flex min-w-0 flex-col">
        <span>
          <T>Continue in terminal</T>
        </span>
        <span className="text-muted-foreground text-xs">
          {working ? (
            <T>Available when the agent stops working</T>
          ) : (
            <T>Opens this session in Claude Code itself</T>
          )}
        </span>
      </span>
    </MenuItem>
  );
}
