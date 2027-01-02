import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { scheduledTaskHistoryLabel } from "@t3tools/client-runtime/scheduled-task-when-asleep";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  type Bot,
  type BotAction,
  type BotProfile,
  type BotRoutine,
  type BotRoutineDraft,
  botTextFits,
} from "@t3tools/contracts/bots";
import { formatTokens, formatUsd } from "@t3tools/shared/usageFormat";
import { part, plural, T, useGT, useLocale, useMessages, Var } from "gt-react";
import { useId } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { useClientSettings } from "../../hooks/useSettings";
import { usePageDraft } from "../../lib/pageDraft";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { useQuietThreadShells } from "../../state/entities";
import { ScheduledRelativeLabel } from "../settings/ScheduledRelativeLabel";
import { scheduleLabel } from "../settings/scheduledTasksSettings.logic";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { BotProblem } from "./BotAccess";
import { BotFields, BotTextField } from "./BotFields";
import { BotGlyph } from "./BotGlyph";
import { BotNotes } from "./BotNotes";
import { NEW_ROUTINE, RoutineFields, useRoutineLack } from "./RoutineFields";
import { botChats, useBotAction, useOpenBotChat, waitsForPerson } from "./useBots";

type Run = (input: BotAction) => Promise<{ readonly bot: Bot | null } | null>;

export function BotPage({
  environmentId,
  bot,
  mayDecide,
  onDeleted,
}: {
  readonly environmentId: EnvironmentId;
  readonly bot: Bot;
  readonly mayDecide: boolean;
  readonly onDeleted: () => void;
}) {
  const gt = useGT();
  const { botId } = bot;
  const { busy, error, run } = useBotAction(environmentId);
  const openChat = useOpenBotChat();
  const chats = new Set(botChats({ environmentId, bot }).map(scopedThreadKey));
  const shells = useQuietThreadShells().filter((shell) =>
    chats.has(scopedThreadKey(scopeThreadRef(shell.environmentId, shell.id))),
  );
  const waiting = shells.find(waitsForPerson);
  const works = shells.some((shell) => threadRuntimeIsActive(shell.runtime));
  const paused = bot.state === "paused";
  const remove = async () => {
    const sure = await requestConfirmDialog(
      gt`Delete ${{ name: bot.name }}? Its role, notes and routines go. Its chats go to the archive.`,
      { confirmLabel: gt`Delete`, variant: "destructive" },
    );
    if (sure === true && (await run({ action: "delete", botId })) !== null) onDeleted();
  };
  return (
    <div className="space-y-8">
      <header className="space-y-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <BotGlyph bot={bot} className="size-5 shrink-0 text-icon-muted" />
          <h2 className="min-w-0 truncate text-base font-medium" dir="auto">
            {bot.name}
          </h2>
          {waiting !== undefined ? (
            <Badge variant="warning">
              <T context="a Bot waits for an answer">Needs you</T>
            </Badge>
          ) : works ? (
            <Badge variant="info">
              <T context="a Bot is busy now">Working</T>
            </Badge>
          ) : paused ? (
            <Badge variant="secondary">
              <T context="a Bot starts nothing for now">Paused</T>
            </Badge>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            onClick={() =>
              void openChat(scopeThreadRef(environmentId, waiting?.id ?? bot.homeThreadId))
            }
          >
            {waiting === undefined ? gt`Open chat` : gt`Answer it`}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={busy || (paused && !mayDecide)}
            onClick={() => void run({ action: paused ? "resume" : "pause", botId })}
          >
            {paused
              ? gt({ context: "verb, lets a Bot start runs again" })`Resume`
              : gt({ context: "verb, a Bot starts no more runs" })`Pause`}
          </Button>
          {works || waiting !== undefined ? (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void run({ action: "stop", botId })}
            >
              <T context="verb, ends what a Bot does now">Stop</T>
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            disabled={busy || !mayDecide}
            onClick={() => void remove()}
          >
            <T>Delete</T>
          </Button>
          <BotProblem error={error} />
        </div>
      </header>
      <Routines
        key={`routines:${botId}`}
        environmentId={environmentId}
        bot={bot}
        mayDecide={mayDecide}
      />
      <Usage bot={bot} />
      <BotNotes environmentId={environmentId} bot={bot} mayDecide={mayDecide} titled />
      <Settings key={botId} bot={bot} environmentId={environmentId} mayDecide={mayDecide} />
    </div>
  );
}

const Title = ({ children }: { readonly children: string }) => (
  <h3 className="text-sm font-medium">{children}</h3>
);

function Usage({ bot }: { readonly bot: Bot }) {
  const gt = useGT();
  const locale = useLocale();
  const { runs, minutes, tokens, tokensPartial, costUsd } = bot.usage;
  const known = [
    gt`${plural({ runs }, { one: part`${{ runs }} run`, other: part`${{ runs }} runs` })}`,
    gt`${plural(
      { minutes },
      { one: part`${{ minutes }} minute`, other: part`${{ minutes }} minutes` },
    )}`,
    ...(tokens === null
      ? []
      : tokensPartial
        ? [gt`more than ${{ tokens: formatTokens(tokens, locale) }} tokens`]
        : [gt`${{ tokens: formatTokens(tokens, locale) }} tokens`]),
    ...(costUsd === null ? [] : [formatUsd(costUsd, locale)]),
  ];
  return (
    <section className="space-y-1">
      <Title>{gt`Last 7 days`}</Title>
      <p className="text-sm text-muted-foreground tabular-nums">{known.join(" · ")}</p>
      <p className="text-sm text-muted-foreground tabular-nums">
        {gt`Today: ${{ runs: bot.runsToday }} of ${{ limit: bot.runsPerDay }} routine runs`}
      </p>
    </section>
  );
}

function Routines({
  environmentId,
  bot,
  mayDecide,
}: {
  readonly environmentId: EnvironmentId;
  readonly bot: Bot;
  readonly mayDecide: boolean;
}) {
  const gt = useGT();
  const { busy, error, run } = useBotAction(environmentId);
  const [adding, setAdding] = usePageDraft<BotRoutineDraft | null>(
    `bot-routine-new:${environmentId}:${bot.botId}`,
    null,
  );
  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <Title>{gt({ context: "work a Bot repeats" })`Routines`}</Title>
        {adding !== null ? null : (
          <Button
            size="sm"
            variant="outline"
            disabled={!mayDecide}
            onClick={() => setAdding(NEW_ROUTINE)}
          >
            <T context="verb, adds a routine">Add</T>
          </Button>
        )}
      </div>
      {bot.routines.length === 0 && adding === null ? (
        <p className="text-sm text-muted-foreground">
          <T>None yet. It works when you write to it.</T>
        </p>
      ) : null}
      <ul className="space-y-2">
        {bot.routines.map((routine) => (
          <Routine
            key={routine.taskId}
            environmentId={environmentId}
            botId={bot.botId}
            routine={routine}
            busy={busy}
            mayDecide={mayDecide}
            run={run}
          />
        ))}
      </ul>
      {adding !== null ? (
        <RoutineForm
          routine={adding}
          busy={busy}
          onChange={setAdding}
          onCancel={() => setAdding(null)}
          onSave={async (routine) => {
            const saved = await run({ action: "save-routine", botId: bot.botId, routine });
            if (saved !== null) setAdding(null);
          }}
        />
      ) : null}
      <BotProblem error={error} />
    </section>
  );
}

function RoutineForm({
  routine,
  busy,
  onChange,
  onSave,
  onCancel,
}: {
  readonly routine: BotRoutineDraft;
  readonly busy: boolean;
  readonly onChange: (routine: BotRoutineDraft) => void;
  readonly onSave: (routine: BotRoutineDraft) => Promise<void>;
  readonly onCancel: () => void;
}) {
  const lack = useRoutineLack()(routine);
  return (
    <form
      className="space-y-4 rounded-lg border p-3"
      onSubmit={(event) => {
        event.preventDefault();
        void onSave({ ...routine, title: routine.title.trim(), prompt: routine.prompt.trim() });
      }}
    >
      <RoutineFields routine={routine} onChange={onChange} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={busy || lack !== null}>
          <T>Save</T>
        </Button>
        <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={onCancel}>
          <T>Cancel</T>
        </Button>
        {lack === null ? null : <p className="self-center text-xs text-muted-foreground">{lack}</p>}
      </div>
    </form>
  );
}

function useWhenText() {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  return ({ when }: BotRoutineDraft) => {
    if (when.type === "pull-request") return gt`After a pull request changes`;
    if (when.type === "commit") return gt`After a new commit on ${{ branch: when.branch }}`;
    const { timeOfDay, weekdays } = when;
    return scheduleLabel(
      { type: "fixed_time", timeOfDay, ...(weekdays === undefined ? {} : { weekdays }) },
      timestampFormat,
      undefined,
      null,
      m,
      locale,
    );
  };
}

function Routine({
  environmentId,
  botId,
  routine,
  busy,
  mayDecide,
  run,
}: {
  readonly environmentId: EnvironmentId;
  readonly botId: string;
  readonly routine: BotRoutine;
  readonly busy: boolean;
  readonly mayDecide: boolean;
  readonly run: Run;
}) {
  const gt = useGT();
  const m = useMessages();
  const titleId = useId();
  const whenText = useWhenText();
  const openChat = useOpenBotChat();
  const { taskId, title, enabled, threadId, last, nextRunAt } = routine;
  const [editing, setEditing] = usePageDraft<BotRoutineDraft | null>(
    `bot-routine:${environmentId}:${botId}:${taskId}`,
    null,
  );
  const act = (action: Extract<BotAction, { taskId: unknown; routine?: never }>["action"]) =>
    void run({ action, botId, taskId } as BotAction);
  const remove = async () => {
    const sure = await requestConfirmDialog(gt`Delete the routine ${{ name: title }}?`, {
      confirmLabel: gt`Delete`,
      variant: "destructive",
    });
    if (sure === true) await run({ action: "delete-routine", botId, taskId });
  };
  if (editing !== null) {
    return (
      <li>
        <RoutineForm
          routine={editing}
          busy={busy}
          onChange={setEditing}
          onCancel={() => setEditing(null)}
          onSave={async (next) => {
            const saved = await run({ action: "save-routine", botId, taskId, routine: next });
            if (saved !== null) setEditing(null);
          }}
        />
      </li>
    );
  }
  return (
    <li className="space-y-2 rounded-lg border p-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 space-y-0.5">
          <p id={titleId} className="text-sm font-medium wrap-anywhere" dir="auto">
            {title}
          </p>
          <p className="text-xs text-muted-foreground">
            {whenText(routine)}
            {enabled && nextRunAt !== null && routine.when.type === "time" ? (
              <>
                {" · "}
                <ScheduledRelativeLabel value={nextRunAt} />
              </>
            ) : null}
          </p>
          {last === null ? null : (
            <p
              className={
                routine.lastRunFailed || last.kind.endsWith("_failed")
                  ? "text-xs text-destructive-foreground wrap-anywhere"
                  : "text-xs text-muted-foreground wrap-anywhere"
              }
            >
              {routine.foundNothing === true ? (
                <T>
                  Checked{" "}
                  <Var>
                    <ScheduledRelativeLabel value={last.at} />
                  </Var>
                  , nothing new
                </T>
              ) : (
                <T>
                  Last: <Var>{scheduledTaskHistoryLabel({ kind: last.kind, count: 1 }, m)}</Var>,{" "}
                  <Var>
                    <ScheduledRelativeLabel value={last.at} />
                  </Var>
                </T>
              )}
              {last.detail === null ? null : ` · ${last.detail}`}
            </p>
          )}
        </div>
        <Switch
          aria-labelledby={titleId}
          checked={enabled}
          disabled={busy || !mayDecide}
          onCheckedChange={(on) => act(on ? "turn-routine-on" : "turn-routine-off")}
        />
      </div>
      <div className="flex flex-wrap gap-1.5">
        <Button
          size="xs"
          variant="outline"
          disabled={busy || !mayDecide}
          onClick={() => act("try-routine")}
        >
          <T context="runs a routine one time, now">Try once</T>
        </Button>
        {threadId === null ? null : (
          <Button
            size="xs"
            variant="outline"
            onClick={() => void openChat(scopeThreadRef(environmentId, threadId))}
          >
            <T>Open its chat</T>
          </Button>
        )}
        <Button
          size="xs"
          variant="ghost"
          disabled={busy || !mayDecide}
          onClick={() => setEditing({ title, prompt: routine.prompt, when: routine.when })}
        >
          <T>Edit</T>
        </Button>
        <Button
          size="xs"
          variant="ghost"
          disabled={busy || !mayDecide}
          onClick={() => void remove()}
        >
          <T>Delete</T>
        </Button>
      </div>
    </li>
  );
}

interface Draft {
  /** The version it was written over. */
  readonly version: number;
  readonly profile: BotProfile;
  readonly notes: string;
  /** The notes it was written over. The Bot and the person may change them meanwhile. */
  readonly notesFrom: string;
}

function Settings({
  environmentId,
  bot,
  mayDecide,
}: {
  readonly environmentId: EnvironmentId;
  readonly bot: Bot;
  readonly mayDecide: boolean;
}) {
  const gt = useGT();
  const { busy, error, run } = useBotAction(environmentId);
  const [draft, setDraft] = usePageDraft<Draft | null>(`bot:${environmentId}:${bot.botId}`, null);
  const { name, icon, role, agent, mode, projectId, runsPerDay, minutesPerRun } = bot;
  const shown = draft ?? {
    version: bot.version,
    profile: { name, icon, role, agent, mode, projectId, runsPerDay, minutesPerRun },
    notes: bot.notes,
    notesFrom: bot.notes,
  };
  const { profile, notes } = shown;
  const overtaken = draft !== null && draft.version !== bot.version;
  const whole = profile.name.trim() !== "" && botTextFits(profile.role) && botTextFits(notes);
  const save = async () => {
    const saved = await run({
      action: "change",
      botId: bot.botId,
      version: shown.version,
      profile: { ...profile, name: profile.name.trim() },
      notes,
      notesFrom: shown.notesFrom,
    });
    if (saved !== null) setDraft(null);
  };
  return (
    <form
      className="space-y-5 border-t pt-6"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <BotFields
        environmentId={environmentId}
        profile={profile}
        disabled={busy || !mayDecide}
        fixedProject
        isCommander={bot.kind === "commander"}
        onChange={(change) => setDraft({ ...shown, profile: { ...profile, ...change } })}
      />
      <BotTextField
        label={gt({ context: "what a Bot remembers" })`Notes`}
        hint={gt`The Bot reads these each time and may add to them.`}
        value={notes}
        disabled={busy || !mayDecide}
        onChange={(next) => setDraft({ ...shown, notes: next })}
      />
      {draft === null ? null : (
        <div className="flex flex-wrap items-center gap-2">
          {overtaken ? (
            <p role="alert" className="basis-full text-sm">
              <T>The Bot changed in the meantime. Discard your changes to see it as it is now.</T>
            </p>
          ) : null}
          <Button type="submit" size="sm" disabled={busy || overtaken || !whole}>
            <T>Save</T>
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => setDraft(null)}
          >
            <T>Discard changes</T>
          </Button>
        </div>
      )}
      <BotProblem error={error} />
    </form>
  );
}
