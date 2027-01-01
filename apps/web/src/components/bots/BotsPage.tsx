import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { ArrowLeftIcon, PlusIcon } from "lucide-react";

import { useEnvironments, usePrimaryEnvironmentId } from "../../state/environments";
import { AppPageWindow } from "../AppPageWindow";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { BotAccess } from "./BotAccess";
import { BotGlyph } from "./BotGlyph";
import { BotPage } from "./BotPage";
import { MakeBot } from "./MakeBot";
import { useBotHosts, useBots } from "./useBots";

export interface BotsSearch {
  readonly env?: EnvironmentId | undefined;
  readonly bot?: string | undefined;
  readonly make?: true | undefined;
}

/** One Bot, the form for a new one, or all of them. */
export function BotsPage({ env, bot: botId, make }: BotsSearch) {
  const gt = useGT();
  const navigate = useNavigate();
  const primary = usePrimaryEnvironmentId();
  const { presentationById } = useEnvironments();
  const hosts = useBotHosts();
  const bots = useBots();
  const host =
    hosts.find(({ environmentId }) => environmentId === env) ??
    hosts.find(({ environmentId }) => environmentId === primary) ??
    hosts[0];
  const go = (search: BotsSearch) => void navigate({ to: "/bots", search, replace: true });
  const nameOf = (environmentId: EnvironmentId) =>
    presentationById.get(environmentId)?.entry.target.label ?? environmentId;
  const shown =
    botId === undefined
      ? undefined
      : bots.find(
          (hosted) => hosted.environmentId === host?.environmentId && hosted.bot.botId === botId,
        )?.bot;
  const makes = make === true || (botId === undefined && bots.length === 0);
  const title = shown === undefined && makes ? gt`Make a Bot` : gt`Bots`;

  return (
    <AppPageWindow
      windowId="bots"
      title={title}
      actions={
        bots.length > 0 && (botId !== undefined || makes) ? (
          <Button size="sm" variant="ghost" onClick={() => go({})}>
            <ArrowLeftIcon />
            <T>All Bots</T>
          </Button>
        ) : undefined
      }
    >
      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
        <div className="mx-auto w-full max-w-2xl space-y-6 px-5 py-6 max-sm:px-3">
          {host === undefined ? (
            <p className="text-sm text-muted-foreground">
              <T>No connected computer can have Bots. Update Fox there.</T>
            </p>
          ) : host.list === null ? (
            <p role="status" className="text-sm text-muted-foreground">
              <T>Loading Bots…</T>
            </p>
          ) : (
            <>
              <BotAccess environmentId={host.environmentId} list={host.list} />
              {shown !== undefined ? (
                <BotPage
                  environmentId={host.environmentId}
                  bot={shown}
                  mayDecide={host.list.mayDecide}
                  onDeleted={() => go({})}
                />
              ) : makes ? (
                <>
                  {hosts.length > 1 ? (
                    <Select
                      value={host.environmentId}
                      onValueChange={(next) => {
                        if (next !== null) go({ env: next, make: true });
                      }}
                    >
                      <SelectTrigger size="sm" className="max-w-72" aria-label={gt`Computer`}>
                        <SelectValue>{nameOf(host.environmentId)}</SelectValue>
                      </SelectTrigger>
                      <SelectPopup>
                        {hosts.map(({ environmentId }) => (
                          <SelectItem key={environmentId} value={environmentId}>
                            {nameOf(environmentId)}
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>
                  ) : null}
                  <MakeBot
                    key={host.environmentId}
                    environmentId={host.environmentId}
                    disabled={!host.list.mayDecide}
                    onMade={(made) => go({ env: host.environmentId, bot: made })}
                  />
                </>
              ) : (
                <>
                  {botId === undefined ? null : (
                    <p className="text-sm text-muted-foreground">
                      <T>This Bot is gone.</T>
                    </p>
                  )}
                  <ul className="divide-y rounded-lg border">
                    {bots.map(({ environmentId, bot }) => (
                      <li key={`${environmentId}:${bot.botId}`}>
                        <button
                          type="button"
                          className="flex w-full cursor-pointer items-center gap-3 px-3 py-2.5 text-left outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                          onClick={() => go({ env: environmentId, bot: bot.botId })}
                        >
                          <BotGlyph bot={bot} className="size-4 shrink-0 text-icon-muted" />
                          <span className="min-w-0 flex-1 truncate text-sm" dir="auto">
                            {bot.name}
                          </span>
                          <span className="min-w-0 truncate text-xs text-muted-foreground">
                            {bot.state === "paused"
                              ? gt({ context: "a Bot starts nothing for now" })`Paused`
                              : hosts.length > 1
                                ? nameOf(environmentId)
                                : null}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                  <Button
                    data-tour="bot-make"
                    size="sm"
                    variant="outline"
                    onClick={() => go({ env: host.environmentId, make: true })}
                  >
                    <PlusIcon />
                    <T>Make a Bot</T>
                  </Button>
                </>
              )}
            </>
          )}
        </div>
      </div>
    </AppPageWindow>
  );
}
