import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT, useMessages } from "gt-react";
import { ChevronDownIcon } from "lucide-react";
import { useId } from "react";

import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../../hooks/useSettings";
import { useManagedPolicy } from "../../../state/managedPolicy";
import { resolveRuntimeModeOptions, runtimeModeOptions } from "../../chat/runtimeModeConfig";
import { useMediaQuery } from "../../../hooks/useMediaQuery";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../../ui/collapsible";
import { SetupCard } from "./SetupCard";

export function usePermissionChoice(environmentId: EnvironmentId) {
  const mode = useEnvironmentSettings(environmentId, (settings) => settings.defaultRuntimeMode);
  const options = resolveRuntimeModeOptions(
    runtimeModeOptions,
    useManagedPolicy(environmentId),
    useMessages(),
  );
  return { mode, options, chosen: options.find((option) => option.mode === mode) };
}

/** How much agents may do in new chats: a name and one line for each choice, folded on a phone. */
export function PermissionChoice({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const name = useId();
  const { mode, options, chosen } = usePermissionChoice(environmentId);
  const update = useUpdateEnvironmentSettings(environmentId);
  const isWide = useMediaQuery("md");
  const choices = (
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
  );
  return isWide ? (
    <SetupCard title={gt`What agents may do`}>{choices}</SetupCard>
  ) : (
    <SetupCard>
      <Collapsible>
        <CollapsibleTrigger className="group flex min-h-10 w-full items-center gap-3 rounded-md text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
          <span className="min-w-0 flex-1">
            {gt`What agents may do`}
            <span className="block text-xs text-muted-foreground">
              {chosen?.label}: {chosen?.description}
            </span>
          </span>
          <ChevronDownIcon className="size-4 text-muted-foreground group-data-panel-open:rotate-180" />
        </CollapsibleTrigger>
        <CollapsiblePanel>{choices}</CollapsiblePanel>
      </Collapsible>
    </SetupCard>
  );
}
