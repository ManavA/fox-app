import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react";

import type { DraftId } from "../../composerDraftStore";
import { BotGlyph } from "./BotGlyph";
import { useBots, useOpenBotChat } from "./useBots";

/** Above the models of a new chat: the Bots of its computer. A press goes on in the Bot's chat. */
export function BotPickerRows({
  environmentId,
  draftId,
  search,
  onPick,
}: {
  readonly environmentId: EnvironmentId;
  readonly draftId: DraftId;
  /** What stands in the search field of the models. */
  readonly search: string;
  readonly onPick: () => void;
}) {
  const gt = useGT();
  const openChat = useOpenBotChat();
  const wanted = search.trim().toLocaleLowerCase();
  const bots = useBots().filter(
    (hosted) =>
      hosted.environmentId === environmentId &&
      hosted.bot.name.toLocaleLowerCase().includes(wanted),
  );
  if (bots.length === 0) return null;
  return (
    <section
      aria-label={gt`Bots`}
      data-model-picker-bots
      className="max-h-34 shrink-0 overflow-y-auto border-b border-border/70 p-1"
    >
      <h3 className="px-2 py-1 text-xs text-muted-foreground">{gt`Bots`}</h3>
      {bots.map(({ bot }) => (
        <button
          key={bot.botId}
          type="button"
          className="flex h-8 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-sm outline-none hover:bg-accent focus-visible:bg-accent pointer-coarse:h-10"
          onClick={() => {
            onPick();
            void openChat(scopeThreadRef(environmentId, bot.homeThreadId), draftId);
          }}
        >
          <BotGlyph bot={bot} className="size-4 shrink-0 text-icon-muted" />
          <span className="min-w-0 truncate" dir="auto">
            {bot.name}
          </span>
        </button>
      ))}
    </section>
  );
}
