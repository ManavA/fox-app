import { useAtomValue } from "@effect/atom-react";
import { namedDefaultModel } from "@t3tools/client-runtime/scheduled-task-model";
import { botNameFrom, readBotSentence } from "@t3tools/client-runtime/state/bots";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  BOT_MINUTES_PER_RUN,
  BOT_RUNS_PER_DAY,
  type Bot,
  type BotProfile,
  type BotRoutineDraft,
  botTextFits,
} from "@t3tools/contracts/bots";
import { T, useGT, useMessages } from "gt-react";
import { useId } from "react";

import { openCommandPalette } from "../../commandPaletteBus";
import { useConnectAgent } from "../../hooks/useConnectAgent";
import { useCurrentProjectRef } from "../../hooks/useCurrentProjectRef";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { usePageDraft } from "../../lib/pageDraft";
import { randomUUID } from "../../lib/utils";
import { useProjects } from "../../state/entities";
import { useManagedPolicy } from "../../state/managedPolicy";
import { providersIgnoringCheckedAtAtom } from "../../state/server";
import { NewProjectButton } from "../newProject/NewProjectButton";
import { Button } from "../ui/button";
import { Label } from "../ui/label";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { BotProblem } from "./BotAccess";
import { BotFields } from "./BotFields";
import { BOT_ICONS } from "./BotGlyph";
import { BOT_TEMPLATES } from "./botTemplates";
import { NEW_ROUTINE, RoutineFields, useRoutineLack } from "./RoutineFields";
import { useBotAction } from "./useBots";

interface Draft {
  /** The same press of Make twice makes one Bot. */
  readonly key: string;
  readonly profile: BotProfile;
  readonly routine: BotRoutineDraft;
  /** A routine that is switched off keeps its words until Make. */
  readonly hasRoutine: boolean;
}

export function MakeBot({
  environmentId,
  disabled,
  onMade,
}: {
  readonly environmentId: EnvironmentId;
  readonly disabled: boolean;
  readonly onMade: (bot: Bot) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const sentenceId = useId();
  const exampleId = useId();
  const routineSwitchId = useId();
  const [sentence, setSentence] = usePageDraft(`bot-sentence:${environmentId}`, "");
  const [draft, setDraft] = usePageDraft<Draft | null>(`bot-new:${environmentId}`, null);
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
    namedDefaultModel(
      { settings, providers, managedPolicy },
      projects.find(({ id }) => id === projectId) ?? null,
    );
  const connectAgent = useConnectAgent();
  const routineLack = useRoutineLack();
  const missing =
    here === undefined
      ? {
          text: gt`Add a project first. A Bot works in one.`,
          way: gt`Add project`,
          go: () => openCommandPalette({ open: "add-project", browseEnvironmentId: environmentId }),
        }
      : agentIn(here.id) === null
        ? {
            text: gt`Connect an agent or sign in to one first. A Bot works with it.`,
            way: gt`Connect an agent`,
            go: () => connectAgent(environmentId),
          }
        : null;

  const begin = (
    start: Pick<BotProfile, "name" | "icon" | "role">,
    routine: BotRoutineDraft | null,
    named?: BotProfile["projectId"],
  ) => {
    const projectId = named ?? here?.id;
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
      routine: routine ?? NEW_ROUTINE,
      hasRoutine: routine !== null,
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
          {missing === null ? null : (
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-sm text-muted-foreground">{missing.text}</p>
              <Button type="button" size="sm" variant="outline" onClick={missing.go}>
                {missing.way}
              </Button>
              {here === undefined ? (
                <NewProjectButton
                  environmentId={environmentId}
                  disabled={disabled}
                  onCreated={() => undefined}
                />
              ) : null}
            </div>
          )}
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

  const { profile, routine, hasRoutine } = draft;
  const lack =
    profile.name.trim() === ""
      ? gt`Give the Bot a name.`
      : hasRoutine
        ? routineLack(routine)
        : null;
  const whole = lack === null && botTextFits(profile.role);
  const make = async () => {
    const made = await run({
      action: "make",
      key: draft.key,
      profile: { ...profile, name: profile.name.trim() },
      ...(hasRoutine
        ? {
            routine: {
              ...routine,
              title: routine.title.trim(),
              prompt: routine.prompt.trim(),
            },
          }
        : {}),
    });
    if (made?.bot == null) return;
    setSentence("");
    setDraft(null);
    onMade(made.bot);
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
            checked={hasRoutine}
            disabled={busy}
            onCheckedChange={(on) => setDraft({ ...draft, hasRoutine: on })}
          />
        </div>
        {!hasRoutine ? null : (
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
        {lack === null ? null : <p className="self-center text-sm text-muted-foreground">{lack}</p>}
        <BotProblem error={error} />
      </div>
    </form>
  );
}
