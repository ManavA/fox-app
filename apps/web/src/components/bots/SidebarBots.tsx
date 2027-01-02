import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { PlusIcon, SlidersHorizontalIcon } from "lucide-react";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import { cn } from "../../lib/utils";
import { useEnvironments, usePrimaryEnvironmentId } from "../../state/environments";
import { useLeavePage } from "../sidebar/mainAppLocation";
import { Button } from "../ui/button";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarGroup, useSidebarMobile } from "../ui/sidebar";
import { BotGlyph } from "./BotGlyph";
import { botChats, type HostedBot, useBots, useOpenBotChat, waitsForPerson } from "./useBots";

const EXPANDED_KEY = "t3code:sidebar:bots-expanded";

/** The Bots above the chats, once there is one. */
export function SidebarBots({
  shells,
  excludedEnvironmentIds,
  openChatKey,
}: {
  readonly shells: ReadonlyArray<EnvironmentThreadShell>;
  /** Computers the person took out of the list. */
  readonly excludedEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly openChatKey: string | null;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const leavePage = useLeavePage();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const [expanded, setExpanded] = useLocalStorage(EXPANDED_KEY, true, Schema.Boolean);
  const bots = useBots().filter(({ environmentId }) => !excludedEnvironmentIds.has(environmentId));
  if (bots.length === 0) return null;
  const waiting = new Map(
    shells
      .filter(waitsForPerson)
      .map((shell) => [
        scopedThreadKey(scopeThreadRef(shell.environmentId, shell.id)),
        scopeThreadRef(shell.environmentId, shell.id),
      ]),
  );
  const someAsks = bots.some((hosted) =>
    botChats(hosted).some((chat) => waiting.has(scopedThreadKey(chat))),
  );
  const leave = () => {
    if (isMobile) setOpenMobile(false);
  };
  return (
    <SidebarGroup>
      <section aria-label={gt`Bots`} className="group/bots mb-1" data-testid="sidebar-bots">
        <div className="relative mx-0.5 flex h-8 items-center">
          <div className="min-w-0 flex-1">
            <CollapsibleSectionHeader
              expanded={expanded}
              onClick={() => setExpanded(!expanded)}
              accessory={
                expanded || !someAsks ? null : (
                  <span className="shrink-0 text-warning-foreground">
                    <T context="a Bot waits for an answer">Needs you</T>
                  </span>
                )
              }
            >
              {gt`Bots`}
            </CollapsibleSectionHeader>
          </div>
          <SharedTooltipTrigger
            label={gt`Make a Bot`}
            render={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                className="shrink-0"
                aria-label={gt`Make a Bot`}
                onClick={() => {
                  leave();
                  if (leavePage("/bots", ({ make }) => make === true)) return;
                  void navigate({ to: "/bots", search: { make: true } });
                }}
              />
            }
          >
            <PlusIcon />
          </SharedTooltipTrigger>
        </div>
        {expanded ? (
          <ul>
            {bots.map((hosted) => (
              <BotRow
                key={`${hosted.environmentId}:${hosted.bot.botId}`}
                hosted={hosted}
                openChatKey={openChatKey}
                waiting={waiting}
                onLeave={leave}
              />
            ))}
          </ul>
        ) : null}
      </section>
    </SidebarGroup>
  );
}

function BotRow({
  hosted,
  openChatKey,
  waiting,
  onLeave,
}: {
  readonly hosted: HostedBot;
  readonly openChatKey: string | null;
  readonly waiting: ReadonlyMap<string, ReturnType<typeof scopeThreadRef>>;
  readonly onLeave: () => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const leavePage = useLeavePage();
  const openChat = useOpenBotChat();
  const primary = usePrimaryEnvironmentId();
  const { presentationById } = useEnvironments();
  const { environmentId, bot } = hosted;
  const chats = botChats(hosted);
  const keys = chats.map(scopedThreadKey);
  const asks = keys.flatMap((key) => waiting.get(key) ?? [])[0];
  const active = openChatKey !== null && keys.includes(openChatKey);
  const computer =
    environmentId === primary ? undefined : presentationById.get(environmentId)?.entry.target.label;
  return (
    <li
      className={cn(
        "group/bot flex h-8 items-center rounded-(--control-radius) hover:bg-sidebar-row-hover",
        active && "bg-sidebar-row-active",
      )}
    >
      <button
        type="button"
        aria-current={active ? "page" : undefined}
        className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-(--control-radius) px-(--sidebar-row-content-inset) text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        onClick={() => {
          onLeave();
          void openChat(asks ?? chats[0]!);
        }}
      >
        <BotGlyph bot={bot} className="size-4 shrink-0 text-icon-muted" />
        <span
          className={cn("min-w-0 truncate", bot.state === "paused" && "text-muted-foreground")}
          dir="auto"
        >
          {bot.name}
        </span>
        {computer === undefined ? null : (
          <span className="min-w-0 truncate text-xs text-muted-foreground">{computer}</span>
        )}
        {asks === undefined ? null : (
          <span className="ms-auto shrink-0 text-xs text-warning-foreground">
            <T context="a Bot waits for an answer">Needs you</T>
          </span>
        )}
      </button>
      <span className="me-1 flex shrink-0 opacity-0 group-focus-within/bot:opacity-100 group-hover/bot:opacity-100 pointer-coarse:opacity-100">
        <SharedTooltipTrigger
          label={gt`Settings of ${{ name: bot.name }}`}
          render={
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt`Settings of ${{ name: bot.name }}`}
              onClick={() => {
                onLeave();
                if (
                  leavePage("/bots", (open) => open.env === environmentId && open.bot === bot.botId)
                )
                  return;
                void navigate({ to: "/bots", search: { env: environmentId, bot: bot.botId } });
              }}
            />
          }
        >
          <SlidersHorizontalIcon />
        </SharedTooltipTrigger>
      </span>
    </li>
  );
}
