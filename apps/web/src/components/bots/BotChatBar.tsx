import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useNavigate } from "@tanstack/react-router";
import { T, useMessages } from "gt-react";

import { resolveRuntimeModeOption } from "../chat/runtimeModeConfig";
import { Button } from "../ui/button";
import { BotAccess } from "./BotAccess";
import { BotGlyph } from "./BotGlyph";
import { BotNotes } from "./BotNotes";
import { useBotHosts, useBotOfChat } from "./useBots";

/** Above the message field of a Bot's chat: who it is, what it may do, and what it noted here. */
export function BotChatBar({
  environmentId,
  threadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: string;
}) {
  const m = useMessages();
  const navigate = useNavigate();
  const bot = useBotOfChat(environmentId, threadId);
  const list = useBotHosts().find((host) => host.environmentId === environmentId)?.list;
  if (bot === null || list == null) return null;
  const mode = resolveRuntimeModeOption(bot.mode, m);
  return (
    <div
      data-testid="bot-chat-bar"
      className="mx-auto w-full max-w-(--chat-content-max-width) space-y-1 px-2 pb-2 text-xs text-foreground"
    >
      <div className="flex min-w-0 items-center gap-2">
        <BotGlyph bot={bot} className="size-3.5 shrink-0 text-icon-muted" />
        <span className="min-w-0 truncate font-medium" dir="auto">
          {bot.name}
        </span>
        <span className="shrink-0 text-muted-foreground">{mode.label}</span>
        {bot.state === "paused" ? (
          <span className="shrink-0 text-muted-foreground">
            <T context="a Bot starts nothing for now">Paused</T>
          </span>
        ) : null}
        <Button
          size="xs"
          variant="ghost"
          className="ms-auto shrink-0"
          onClick={() =>
            void navigate({ to: "/bots", search: { env: environmentId, bot: bot.botId } })
          }
        >
          <T>Bot settings</T>
        </Button>
      </div>
      {list.mayDecide ? null : <BotAccess environmentId={environmentId} list={list} />}
      <BotNotes
        environmentId={environmentId}
        bot={bot}
        mayDecide={list.mayDecide}
        threadId={threadId}
      />
    </div>
  );
}
