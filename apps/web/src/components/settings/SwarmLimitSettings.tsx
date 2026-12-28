import { MAX_SWARM_DEPTH, MAX_SWARM_WORKERS } from "@t3tools/contracts/swarm";
import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import { useGT } from "gt-react";

import { NumberField, NumberFieldGroup, NumberFieldInput } from "../ui/number-field";
import { commitNumberFieldOnEnter } from "./commitNumberFieldOnEnter";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";
import { useSearchableSetting } from "./settingsSearch";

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

export function SwarmLimitSettings() {
  const gt = useGT();
  return (
    <>
      <LimitRow
        id="swarm-worker-limit"
        setting="swarmWorkerLimit"
        max={MAX_SWARM_WORKERS}
        label={gt`Agents working at once`}
        description={gt`How many workers of agent groups run at the same time on this machine. More tasks wait for a free place.`}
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
