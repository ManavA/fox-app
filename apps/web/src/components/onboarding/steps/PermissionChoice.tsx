import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT, useMessages } from "gt-react";
import { useId } from "react";

import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../../hooks/useSettings";
import { useManagedPolicy } from "../../../state/managedPolicy";
import { resolveRuntimeModeOptions, runtimeModeOptions } from "../../chat/runtimeModeConfig";
import { SetupCard } from "./SetupCard";

/** How much agents may do in new chats: a name and one line for each choice. */
export function PermissionChoice({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const name = useId();
  const mode = useEnvironmentSettings(environmentId, (settings) => settings.defaultRuntimeMode);
  const update = useUpdateEnvironmentSettings(environmentId);
  const options = resolveRuntimeModeOptions(
    runtimeModeOptions,
    useManagedPolicy(environmentId),
    useMessages(),
  );
  return (
    <SetupCard title={gt`What agents may do`}>
      <div role="radiogroup" aria-label={gt`What agents may do`} className="-mx-2">
        {options.map((option) => (
          <label
            key={option.mode}
            className="flex cursor-pointer items-center gap-3 rounded-md px-2 py-1.5 has-checked:bg-accent has-disabled:cursor-not-allowed has-disabled:opacity-50 has-focus-visible:ring-2 has-focus-visible:ring-inset has-focus-visible:ring-ring"
          >
            <input
              type="radio"
              name={name}
              className="size-3.5 accent-primary"
              checked={option.mode === mode}
              disabled={option.disabledReason !== undefined}
              onChange={() => void update({ defaultRuntimeMode: option.mode })}
            />
            <option.icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 text-sm">
              {option.label}
              <span className="block text-xs text-muted-foreground">
                {option.disabledReason ?? option.description}
              </span>
            </span>
          </label>
        ))}
      </div>
    </SetupCard>
  );
}
