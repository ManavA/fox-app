import { useAtomValue } from "@effect/atom-react";
import { scheduledTaskDefaultModel } from "@t3tools/client-runtime/scheduled-task-model";
import { botNameFrom, readBotSentence } from "@t3tools/client-runtime/state/bots";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  BOT_MINUTES_PER_RUN,
  BOT_RUNS_PER_DAY,
  type BotProfile,
  type BotRoutineDraft,
  botTextFits,
} from "@t3tools/contracts/bots";
import { T, useGT, useMessages } from "gt-react";
import { useId, useState } from "react";

import { useCurrentProjectRef } from "../../hooks/useCurrentProjectRef";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { randomUUID } from "../../lib/utils";
import { useProjects } from "../../state/entities";
import { useManagedPolicy } from "../../state/managedPolicy";
import { providersIgnoringCheckedAtAtom } from "../../state/server";
import { Button } from "../ui/button";
import { Label } from "../ui/label";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { BotProblem } from "./BotAccess";
import { BotFields } from "./BotFields";
import { BOT_ICONS } from "./BotGlyph";
import { BOT_TEMPLATES } from "./botTemplates";
import { NEW_ROUTINE, RoutineFields, routineIsWhole } from "./RoutineFields";
import { useBotAction } from "./useBots";

interface Draft {
  /** The same press of Make twice makes one Bot. */
  readonly key: string;
  readonly profile: BotProfile;
  readonly routine: BotRoutineDraft | null;
}

export function MakeBot({
  environmentId,
  disabled,
  onMade,
}: {
  readonly environmentId: EnvironmentId;
  readonly disabled: boolean;
  readonly onMade: (botId: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const sentenceId = useId();
  const exampleId = useId();
  const routineSwitchId = useId();
  const [sentence, setSentence] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const { busy, error, run } = useBotAction(environmentId);
  const projects = useProjects().filter((project) => project.environmentId === environmentId);
  const current = useCurrentProjectRef();
  const settings = useEnvironmentSettings(environmentId);
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  const managedPolicy = useManagedPolicy(environmentId);

  const here =
    projects.find(
      ({ id }) => current?.environmentId === environmentId && id === current.projectId,
    ) ?? projects[0];
  const agentIn = (projectId: BotProfile["projectId"]) =>
    scheduledTaskDefaultModel(
      { settings, providers, managedPolicy },
      projects.find(({ id }) => id === projectId) ?? null,
    );
  const missing =
    here === undefined
      ? gt`Add a project first. A Bot works in one.`
      : agentIn(here.id) === null
        ? gt`Set up an agent first. A Bot works with one.`
        : null;

  const begin = (
    start: Pick<BotProfile, "name" | "icon" | "role">,
    routine: BotRoutineDraft | null,
    projectId = here?.id,
  ) => {
    const agent = projectId === undefined ? null : agentIn(projectId);
    if (projectId === undefined || agent === null) return;
    setDraft({
      key: randomUUID(),
      profile: {
        ...start,
        agent,
        mode: "approval-required",
        projectId,
        runsPerDay: BOT_RUNS_PER_DAY,
        minutesPerRun: BOT_MINUTES_PER_RUN,
      },
      routine,
    });
  };
  const fromSentence = () => {
    const { when, projectId, prompt } = readBotSentence(sentence, projects);
    const name = botNameFrom(prompt);
    begin(
      { name, icon: "bot", role: when === null ? prompt : "" },
      when === null ? null : { title: name, prompt, when },
      projectId ?? undefined,
    );
  };

  if (draft === null) {
    return (
      <div className="space-y-6">
        <form
          data-tour="bot-sentence"
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            fromSentence();
          }}
        >
          <Label htmlFor={sentenceId}>
            <T>What should it do?</T>
          </Label>
          <Textarea
            id={sentenceId}
            rows={3}
            value={sentence}
            aria-describedby={exampleId}
            onChange={(event) => setSentence(event.target.value)}
          />
          <p id={exampleId} className="text-xs text-muted-foreground">
            <T>For example: Every weekday at 9, tell me what changed in Shop</T>
          </p>
          <Button
            type="submit"
            size="sm"
            disabled={disabled || missing !== null || sentence.trim() === ""}
          >
            <T context="goes on to the next step">Next</T>
          </Button>
          {missing === null ? null : <p className="text-sm text-muted-foreground">{missing}</p>}
        </form>
        <section data-tour-free className="space-y-2">
          <h2 className="text-sm font-medium">
            <T>Or start from one of these</T>
          </h2>
          <ul className="grid gap-2 sm:grid-cols-2">
            {BOT_TEMPLATES.map((template) => {
              const Icon = BOT_ICONS[template.icon];
              return (
                <li key={template.id}>
                  <button
                    type="button"
                    disabled={disabled || missing !== null}
                    className="flex h-full w-full cursor-pointer items-start gap-3 rounded-lg border p-3 text-left outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-64"
                    onClick={() =>
                      begin(
                        { name: m(template.name), icon: template.icon, role: m(template.role) },
                        {
                          title: m(template.routine.title),
                          prompt: m(template.routine.prompt),
                          when: template.routine.when,
                        },
                      )
                    }
                  >
                    <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-icon-muted" />
                    <span className="min-w-0">
                      <span className="block text-sm font-medium">{m(template.name)}</span>
                      <span className="block text-xs text-muted-foreground">
                        {m(template.about)}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      </div>
    );
  }

  const { profile, routine } = draft;
  const whole =
    profile.name.trim() !== "" &&
    botTextFits(profile.role) &&
    (routine === null || routineIsWhole(routine));
  const make = async () => {
    const made = await run({
      action: "make",
      key: draft.key,
      profile: { ...profile, name: profile.name.trim() },
      ...(routine === null
        ? {}
        : {
            routine: {
              ...routine,
              title: routine.title.trim(),
              prompt: routine.prompt.trim(),
            },
          }),
    });
    if (made?.bot != null) onMade(made.bot.botId);
  };
  return (
    <form
      className="space-y-6"
      onSubmit={(event) => {
        event.preventDefault();
        void make();
      }}
    >
      <BotFields
        environmentId={environmentId}
        profile={profile}
        disabled={busy}
        onChange={(change) => setDraft({ ...draft, profile: { ...profile, ...change } })}
      />
      <section data-tour="bot-routine" className="space-y-4 border-t pt-5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <Label htmlFor={routineSwitchId}>
              <T context="work a Bot repeats">Add a routine</T>
            </Label>
            <p className="text-xs text-muted-foreground">
              <T>Starts turned off. Try it once, then turn it on.</T>
            </p>
          </div>
          <Switch
            id={routineSwitchId}
            checked={routine !== null}
            disabled={busy}
            onCheckedChange={(on) => setDraft({ ...draft, routine: on ? NEW_ROUTINE : null })}
          />
        </div>
        {routine === null ? null : (
          <RoutineFields
            routine={routine}
            onChange={(next) => setDraft({ ...draft, routine: next })}
          />
        )}
      </section>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={busy || disabled || !whole}>
          <T context="verb, makes the Bot">Make</T>
        </Button>
        <Button type="button" variant="ghost" disabled={busy} onClick={() => setDraft(null)}>
          <T>Back</T>
        </Button>
        <BotProblem error={error} />
      </div>
    </form>
  );
}
