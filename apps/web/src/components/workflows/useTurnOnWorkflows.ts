import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useState } from "react";

import { useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { useManagedPolicy } from "../../state/managedPolicy";
import { useWorkflowEnvironmentIds } from "./useWorkflowEnvironmentIds";

/** Turns workflows on where the person needs them, so Settings → Labs is no detour. */
export function useTurnOnWorkflows(environmentId: EnvironmentId | null) {
  const [turningOn, setTurningOn] = useState(false);
  const update = useUpdateEnvironmentSettings(environmentId);
  const policy = useManagedPolicy(environmentId);
  const ids = useWorkflowEnvironmentIds();
  return {
    on: environmentId !== null && ids.includes(environmentId),
    /** Who decides instead, when an administrator keeps the switch. */
    lockedBy: isManagedSettingPath(policy, "workflowsEnabled") ? policy?.organization : undefined,
    turningOn,
    /** `next` runs once the server saved it. A refusal shows its own message. */
    turnOn: (next: () => void = () => {}) => {
      setTurningOn(true);
      update(
        { workflowsEnabled: true },
        {
          onSaved: () => {
            setTurningOn(false);
            next();
          },
          onFailed: () => setTurningOn(false),
        },
      );
    },
  };
}
