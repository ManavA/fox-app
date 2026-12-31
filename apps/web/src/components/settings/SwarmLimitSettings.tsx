import { ScopedSwitch } from "./ScopedSwitch";
import {
  DEFAULT_UNIFIED_SETTINGS,
  MAX_SWARM_DEPTH,
  MAX_SWARM_WORKERS,
} from "@t3tools/contracts/settings";
import { pickModelSelection } from "@t3tools/shared/model";
import { useGT } from "gt-react";

import { getCustomModelOptionsByInstance } from "../../modelSelection";
import { providerInstanceEntriesFor } from "../../providerInstances";
import { useEnvironmentProvidersIgnoringCheckedAt } from "../../state/environments";
import { EMPTY_SERVER_PROVIDERS } from "../../state/server";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { NumberField, NumberFieldGroup, NumberFieldInput } from "../ui/number-field";
import { Switch } from "../ui/switch";
import { commitNumberFieldOnEnter } from "./commitNumberFieldOnEnter";
import {
  SETTINGS_PICKER_TRIGGER_CLASSNAME,
  SettingResetButton,
  SettingsRow,
} from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import { useScopedModelDisabledReason } from "./useScopedModelAvailability";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";
import { useSearchableSetting } from "./settingsSearch";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";
import { SwarmRunOnSelect } from "../chat/SwarmPlaces";

function LimitRow({
  id,
  setting,
  max,
  label,
  description,
  resetLabel,
}: {
  readonly id: "swarm-worker-limit" | "swarm-depth-limit";
  readonly setting: "swarmWorkerLimit" | "swarmDepthLimit";
  readonly max: number;
  readonly label: string;
  readonly description: string;
  readonly resetLabel: string;
}) {
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const mixed = useScopedSettingsMixed([setting]);
  const gt = useGT();
  const limit = settings[setting];
  const standard = DEFAULT_UNIFIED_SETTINGS[setting];
  return (
    <SettingsRow
      serverScoped
      {...searchableSetting(id)}
      settingKeys={[setting]}
      description={description}
      resetAction={
        mixed || limit !== standard ? (
          <SettingResetButton
            ariaLabel={resetLabel}
            onClick={() => updateSettings({ [setting]: standard })}
          />
        ) : null
      }
      control={
        <div className="w-24">
          <NumberField
            value={mixed ? null : limit}
            min={1}
            max={max}
            size="sm"
            onValueCommitted={(value) => {
              if (value === null || !Number.isInteger(value) || (!mixed && value === limit)) return;
              updateSettings({ [setting]: value });
            }}
          >
            <NumberFieldGroup>
              <NumberFieldInput
                aria-label={label}
                placeholder={mixed ? gt`Mixed` : undefined}
                onKeyDown={commitNumberFieldOnEnter}
              />
            </NumberFieldGroup>
          </NumberField>
        </div>
      }
    />
  );
}

function WorkerModelRow() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const { target } = useSettingsScope();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const mixed = useScopedSettingsMixed(["swarmWorkerModelSelection"]);
  const providersByEnvironment = useEnvironmentProvidersIgnoringCheckedAt();
  const providers =
    (target ? providersByEnvironment.get(target.environmentId) : undefined) ??
    EMPTY_SERVER_PROVIDERS;
  const entries = providerInstanceEntriesFor(providers, settings, null);
  const selection = settings.swarmWorkerModelSelection;
  const modelDisabledReason = useScopedModelDisabledReason(
    "swarmWorkerModelSelection",
    settings,
    entries,
  );
  const first = entries.find((entry) => entry.models.length > 0);
  const instanceId = selection?.instanceId ?? first?.instanceId;
  const model = selection?.model ?? first?.models[0]?.slug;
  const modelOptions = getCustomModelOptionsByInstance(settings, providers, instanceId, model);

  return (
    <SettingsRow
      serverScoped
      {...searchableSetting("swarm-workers")}
      settingKeys={["swarmWorkerModelSelection"]}
      description={gt`Default model for workers that have no agent or model specified.`}
      resetAction={
        mixed || selection !== null ? (
          <SettingResetButton
            ariaLabel={gt`Reset swarm workers to Automatic`}
            onClick={() => updateSettings({ swarmWorkerModelSelection: null })}
          />
        ) : null
      }
      control={
        instanceId !== undefined && model !== undefined ? (
          <ProviderModelPicker
            environmentId={target?.environmentId ?? null}
            activeInstanceId={instanceId}
            model={model}
            lockedProvider={null}
            instanceEntries={entries}
            modelOptionsByInstance={modelOptions}
            getModelDisabledReason={modelDisabledReason}
            triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
            settingLabel={gt`Swarm workers`}
            {...(mixed
              ? { triggerLabel: gt`Mixed` }
              : selection === null
                ? { triggerLabel: gt`Automatic` }
                : {})}
            onInstanceModelChange={(instanceId, model) =>
              updateSettings({
                swarmWorkerModelSelection: pickModelSelection(
                  mixed ? null : selection,
                  instanceId,
                  model,
                ),
              })
            }
          />
        ) : (
          <span className="text-sm text-muted-foreground">{gt`Automatic`}</span>
        )
      }
    />
  );
}

function RunOnRow() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const { target } = useSettingsScope();
  const { swarmRunOn } = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const mixed = useScopedSettingsMixed(["swarmRunOn"]);
  const groups = useEnvironmentQuery(
    target === null
      ? null
      : orchestrationEnvironment.swarm.subscribe({
          environmentId: target.environmentId,
          input: {},
        }),
  );
  const computers = groups.data?.computers ?? [];
  // Without another computer there is nothing to choose.
  if (computers.length === 0 && swarmRunOn === null) return null;
  return (
    <SettingsRow
      serverScoped
      {...searchableSetting("swarm-run-on")}
      settingKeys={["swarmRunOn"]}
      mixed={mixed}
      description={gt`Automatic takes the computer with the most room. Your choice also beats what an agent asks for.`}
      control={
        <SwarmRunOnSelect
          value={swarmRunOn}
          computers={computers}
          onChange={(runOn) => updateSettings({ swarmRunOn: runOn === "any" ? null : runOn })}
        />
      }
    />
  );
}

export function SwarmLimitSettings() {
  const gt = useGT();
  const setting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const mixed = useScopedSettingsMixed(["acceptRemoteSwarmWorkers"]);
  return (
    <>
      <WorkerModelRow />
      <RunOnRow />
      <SettingsRow
        serverScoped
        {...setting("swarm-tell-clashes")}
        settingKeys={["swarmTellClashes"]}
        title={gt`Tell both agents about clashes automatically`}
        control={
          <ScopedSwitch
            settingKeys={["swarmTellClashes"]}
            checked={settings.swarmTellClashes}
            onCheckedChange={(checked) => updateSettings({ swarmTellClashes: checked })}
          />
        }
      />
      <SettingsRow
        serverScoped
        {...setting("remote-swarm-workers")}
        settingKeys={["acceptRemoteSwarmWorkers"]}
        mixed={mixed}
        description={gt`Let every linked computer start group workers here. Paired computers need only their own access.`}
        control={
          <Switch
            aria-label={gt`Accept workers from paired computers`}
            mixed={mixed}
            checked={!mixed && settings.acceptRemoteSwarmWorkers}
            onCheckedChange={(enabled) => updateSettings({ acceptRemoteSwarmWorkers: enabled })}
          />
        }
      />

      <LimitRow
        id="swarm-worker-limit"
        setting="swarmWorkerLimit"
        max={MAX_SWARM_WORKERS}
        label={gt`Agents working at once`}
        description={gt`How many workers of agent groups run at the same time on this computer. More tasks wait for a free place.`}
        resetLabel={gt`Reset agents working at once to default`}
      />
      <LimitRow
        id="swarm-depth-limit"
        setting="swarmDepthLimit"
        max={MAX_SWARM_DEPTH}
        label={gt`Levels of agents in a group`}
        description={gt`1: only the leading agent starts workers. 2: its workers may start workers too.`}
        resetLabel={gt`Reset levels of agents in a group to default`}
      />
    </>
  );
}
