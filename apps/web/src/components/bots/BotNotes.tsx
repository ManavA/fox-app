import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { Bot } from "@t3tools/contracts/bots";
import { T, useGT } from "gt-react";

import { ScheduledRelativeLabel } from "../settings/ScheduledRelativeLabel";
import { Button } from "../ui/button";
import { BotProblem } from "./BotAccess";
import { useBotAction } from "./useBots";

/** What the Bot added to its notes itself, in one chat or in all. */
export function BotNotes({
  environmentId,
  bot,
  mayDecide,
  threadId,
  titled = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly bot: Bot;
  readonly mayDecide: boolean;
  readonly threadId?: string;
  readonly titled?: boolean;
}) {
  const gt = useGT();
  const { busy, error, run } = useBotAction(environmentId);
  const notes = bot.recentNotes.filter(
    (note) => threadId === undefined || note.threadId === threadId,
  );
  if (notes.length === 0) return null;
  return (
    <section className="space-y-2" aria-label={gt`Notes the Bot wrote`}>
      {titled ? (
        <h3 className="text-sm font-medium">
          <T>Notes the Bot wrote</T>
        </h3>
      ) : null}
      <ul className="space-y-1">
        {(titled ? notes : notes.slice(0, 2)).map((note) => (
          <li key={note.noteId} className="flex items-start gap-2 text-xs">
            <p className="min-w-0 flex-1 py-1 wrap-anywhere" dir="auto">
              {note.text}{" "}
              <span className="text-muted-foreground">
                <ScheduledRelativeLabel value={note.at} />
              </span>
            </p>
            <Button
              size="xs"
              variant="ghost"
              disabled={busy || !mayDecide}
              aria-label={gt`Undo the note: ${{ note: note.text }}`}
              onClick={() =>
                void run({ action: "undo-note", botId: bot.botId, noteId: note.noteId })
              }
            >
              <T>Undo</T>
            </Button>
          </li>
        ))}
      </ul>
      <BotProblem error={error} />
    </section>
  );
}
