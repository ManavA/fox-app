import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  BOT_TEXT_MAX_BYTES,
  type BotIcon,
  BotIcon as BotIconSchema,
  type BotProfile,
  botTextFits,
} from "@t3tools/contracts/bots";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { createModelSelection } from "@t3tools/shared/model";
import { useGT, useMessages } from "gt-react";
import { type ReactNode, useId } from "react";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import { getCustomModelOptionsByInstance } from "../../modelSelection";
import { providerInstanceEntriesFor } from "../../providerInstances";
import { useProjects } from "../../state/entities";
import { useManagedPolicy } from "../../state/managedPolicy";
import { providersIgnoringCheckedAtAtom } from "../../state/server";
import { NewProjectButton } from "../newProject/NewProjectButton";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { resolveRuntimeModeOptions, runtimeModeOptions } from "../chat/runtimeModeConfig";
import { TraitsPicker } from "../chat/TraitsPicker";
import { SETTINGS_PICKER_TRIGGER_CLASSNAME } from "../settings/settingsLayout";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import {
  NumberField,
  NumberFieldDecrement,
  NumberFieldGroup,
  NumberFieldIncrement,
  NumberFieldInput,
} from "../ui/number-field";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { Toggle } from "../ui/toggle";
import { ToggleGroup } from "../ui/toggle-group";
import { BOT_ICONS } from "./BotGlyph";

export function BotField({
  label,
  hint,
  htmlFor,
  children,
}: {
  readonly label: string;
  readonly hint?: string;
  readonly htmlFor?: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="min-w-0 space-y-1.5">
      <Label className="block" htmlFor={htmlFor}>
        {label}
      </Label>
      {children}
      {hint === undefined ? null : <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

/** A text that goes to the agent whole or not at all. */
export function BotTextField({
  label,
  hint,
  value,
  disabled,
  onChange,
}: {
  readonly label: string;
  readonly hint?: string;
  readonly value: string;
  readonly disabled?: boolean;
  readonly onChange: (value: string) => void;
}) {
  const gt = useGT();
  const id = useId();
  const fits = botTextFits(value);
  return (
    <BotField label={label} htmlFor={id} {...(hint === undefined ? {} : { hint })}>
      <Textarea
        id={id}
        value={value}
        rows={4}
        disabled={disabled}
        aria-invalid={!fits}
        onChange={(event) => onChange(event.target.value)}
      />
      {fits ? null : (
        <p role="alert" className="text-xs text-destructive-foreground">
          {gt`This is too long. About ${{ count: BOT_TEXT_MAX_BYTES }} letters fit.`}
        </p>
      )}
    </BotField>
  );
}

function CountField({
  label,
  value,
  max,
  disabled,
  onChange,
}: {
  readonly label: string;
  readonly value: number;
  readonly max: number;
  readonly disabled: boolean;
  readonly onChange: (value: number) => void;
}) {
  const gt = useGT();
  const id = useId();
  return (
    <BotField label={label} htmlFor={id}>
      <NumberField
        id={id}
        size="sm"
        className="w-36"
        min={1}
        max={max}
        value={value}
        disabled={disabled}
        onValueChange={(next) => {
          if (next !== null) onChange(next);
        }}
      >
        <NumberFieldGroup>
          <NumberFieldDecrement aria-label={gt`${{ label }}: less`} />
          <NumberFieldInput />
          <NumberFieldIncrement aria-label={gt`${{ label }}: more`} />
        </NumberFieldGroup>
      </NumberField>
    </BotField>
  );
}

const MODE_ID = "bot-permission";

export function BotFields({
  environmentId,
  profile,
  disabled = false,
  fixedProject = false,
  isCommander = false,
  onChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly profile: BotProfile;
  readonly disabled?: boolean;
  /** A Bot stays in the project it was made in. */
  readonly fixedProject?: boolean;
  readonly isCommander?: boolean;
  readonly onChange: (change: Partial<BotProfile>) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const nameId = useId();
  const projectFieldId = useId();
  const projects = useProjects().filter((project) => project.environmentId === environmentId);
  const settings = useEnvironmentSettings(environmentId);
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  const policy = useManagedPolicy(environmentId);
  const entries = providerInstanceEntriesFor(providers, settings, profile.projectId);
  const { agent } = profile;
  const entry = entries.find(({ instanceId }) => instanceId === agent.instanceId);
  const supportedModes = entry?.snapshot.supportedRuntimeModes;
  const modes = resolveRuntimeModeOptions(
    supportedModes?.length ? supportedModes : runtimeModeOptions,
    policy,
    m,
  );
  const mode = modes.find((option) => option.mode === profile.mode);
  const setAgent = (next: ModelSelection) => onChange({ agent: next });
  return (
    <div className="space-y-5">
      {isCommander ? null : (
        <div className="space-y-3">
          <BotField label={gt({ context: "label of a Bot's name field" })`Name`} htmlFor={nameId}>
            <Input
              id={nameId}
              value={profile.name}
              maxLength={60}
              disabled={disabled}
              onChange={(event) => onChange({ name: event.target.value })}
            />
          </BotField>
          <ToggleGroup
            size="sm"
            variant="default"
            className="max-sm:grid max-sm:grid-cols-5"
            aria-label={gt({ context: "picture beside a Bot's name" })`Icon`}
            disabled={disabled}
            value={[profile.icon]}
            onValueChange={([icon]) => {
              if (icon !== undefined) onChange({ icon: icon as BotIcon });
            }}
          >
            {BotIconSchema.literals.map((icon, index) => {
              const Icon = BOT_ICONS[icon];
              return (
                <Toggle
                  key={icon}
                  value={icon}
                  variant="ghost"
                  aria-label={gt`Icon ${{ number: index + 1 }}`}
                >
                  <Icon className="opacity-100" />
                </Toggle>
              );
            })}
          </ToggleGroup>
        </div>
      )}
      <BotTextField
        label={gt({ context: "what a Bot is there for" })`Role`}
        hint={gt`The agent gets this with every message.`}
        value={profile.role}
        disabled={disabled}
        onChange={(role) => onChange({ role })}
      />
      <BotField label={gt({ context: "the AI agent and model of a Bot" })`Agent`}>
        <div className="flex flex-wrap items-center gap-1.5">
          <ProviderModelPicker
            environmentId={environmentId}
            disabled={disabled}
            activeInstanceId={agent.instanceId}
            model={agent.model}
            lockedProvider={null}
            instanceEntries={entries}
            modelOptionsByInstance={getCustomModelOptionsByInstance(
              settings,
              providers,
              agent.instanceId,
              agent.model,
              { keepHiddenSelection: true },
            )}
            isComposerOwned={false}
            triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
            settingLabel={gt({ context: "the AI agent and model of a Bot" })`Agent`}
            onInstanceModelChange={(instanceId, model) => {
              if (instanceId !== agent.instanceId || model !== agent.model) {
                setAgent(createModelSelection(instanceId, model));
              }
            }}
          />
          {entry === undefined || disabled ? null : (
            <TraitsPicker
              provider={entry.driverKind}
              models={entry.models}
              model={agent.model}
              modelOptions={agent.options ?? []}
              allowPromptInjectedEffort={false}
              triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
              onModelOptionsChange={(options) =>
                setAgent(createModelSelection(agent.instanceId, agent.model, options))
              }
            />
          )}
        </div>
      </BotField>
      <div className="grid gap-5 sm:grid-cols-2">
        <BotField
          label={gt`Permission`}
          htmlFor={MODE_ID}
          hint={mode?.disabledReason ?? mode?.description ?? ""}
        >
          <Select
            value={profile.mode}
            disabled={disabled}
            onValueChange={(next) => {
              if (next !== null) onChange({ mode: next });
            }}
          >
            <SelectTrigger id={MODE_ID} size="sm">
              <SelectValue>{mode?.label}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {modes.map((option) => (
                <SelectItem
                  key={option.mode}
                  value={option.mode}
                  disabled={option.disabledReason !== undefined}
                >
                  {option.label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </BotField>
        <BotField
          label={gt`Project`}
          htmlFor={projectFieldId}
          {...(fixedProject ? { hint: gt`A Bot stays in its project.` } : {})}
        >
          <Select
            value={profile.projectId}
            disabled={disabled || fixedProject}
            onValueChange={(next) => {
              if (next !== null) onChange({ projectId: next });
            }}
          >
            <SelectTrigger id={projectFieldId} size="sm">
              <SelectValue>
                {projects.find(({ id }) => id === profile.projectId)?.title}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {projects.map((project) => (
                <SelectItem key={project.id} value={project.id}>
                  {project.title}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
          {fixedProject ? null : (
            <NewProjectButton
              environmentId={environmentId}
              disabled={disabled}
              onCreated={({ projectId }) => onChange({ projectId })}
            />
          )}
        </BotField>
        <CountField
          label={gt`Runs a day`}
          value={profile.runsPerDay}
          max={48}
          disabled={disabled}
          onChange={(runsPerDay) => onChange({ runsPerDay })}
        />
        <CountField
          label={gt`Minutes for each run`}
          value={profile.minutesPerRun}
          max={240}
          disabled={disabled}
          onChange={(minutesPerRun) => onChange({ minutesPerRun })}
        />
      </div>
    </div>
  );
}
