import {
  managedRuntimeModeDenial,
  providerRuntimeModeLimitMessage,
} from "@t3tools/client-runtime/contract-labels";
import type { ManagedPolicySummary } from "@t3tools/contracts/managedPolicy";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type { ProviderRuntimeModeLimit } from "@t3tools/contracts/server";
import { mSource, msg, type Msg } from "gt-react";
import type { MessageResolver } from "~/i18n/messages";
import {
  type LucideIcon,
  LockIcon,
  PenLineIcon,
  ShieldCheckIcon,
  ShieldOffIcon,
  ZapIcon,
} from "lucide-react";

export const runtimeModeConfig: Record<
  RuntimeMode,
  { label: string | Msg; description: string; icon: LucideIcon }
> = {
  "approval-required": {
    label: msg({ context: "permission mode, agent asks before acting" })`Supervised`,
    description: msg("Asks before each command and change."),
    icon: LockIcon,
  },
  "auto-accept-edits": {
    label: msg("Auto-accept edits"),
    description: msg("Changes files, asks before the rest."),
    icon: PenLineIcon,
  },
  auto: {
    label: msg({ context: "permission mode, provider approves routine actions" })`Auto`,
    description: msg("The agent approves routine steps itself."),
    icon: ShieldCheckIcon,
  },
  "full-access": {
    label: msg("Full access"),
    description: msg("Runs commands and edits files without asking"),
    // An open lock reads like a closed one at small sizes; a crossed shield does not.
    icon: ShieldOffIcon,
  },
};

/** What a chat shows instead of its own mode while Super agent mode is on. */
export const resolveSuperAgentOption = (resolve: MessageResolver) => ({
  label: resolve(msg("Super agent mode")),
  description: resolve(msg("All permissions for every agent, in all chats.")),
  icon: ZapIcon,
});

export const runtimeModeOptions = Object.keys(runtimeModeConfig) as RuntimeMode[];

/** The modes a provider supports (all when it reports none) and the mode a thread really runs in. */
export function resolveCompatibleRuntimeMode(
  runtimeMode: RuntimeMode,
  supportedRuntimeModes: ReadonlyArray<RuntimeMode> | undefined,
) {
  const modes =
    supportedRuntimeModes === undefined
      ? runtimeModeOptions
      : runtimeModeOptions.filter((mode) => supportedRuntimeModes.includes(mode));
  const mode =
    !modes.includes(runtimeMode) && modes.includes("approval-required")
      ? "approval-required"
      : runtimeMode;
  return { modes, mode };
}

/** The permission modes every agent in a draft can run. */
export function draftSupportedRuntimeModes(
  activeProviderModes: ReadonlyArray<RuntimeMode> | undefined,
  multipleModelSelections: ReadonlyArray<{ readonly instanceId: string }> | null,
  providers: ReadonlyArray<{
    readonly instanceId: string;
    readonly supportedRuntimeModes?: ReadonlyArray<RuntimeMode> | undefined;
  }>,
) {
  if (multipleModelSelections === null || multipleModelSelections.length === 0) {
    return activeProviderModes?.length === 0 ? undefined : activeProviderModes;
  }
  const supported = multipleModelSelections.flatMap((selection) => {
    const modes = providers.find(
      (provider) => provider.instanceId === selection.instanceId,
    )?.supportedRuntimeModes;
    return modes && modes.length > 0 ? [modes] : [];
  });
  return supported.length === 0
    ? undefined
    : runtimeModeOptions.filter((mode) => supported.every((modes) => modes.includes(mode)));
}

/**
 * The provider whose folder limits a draft's send is under: the one every thread it starts will
 * use. Selected models on different providers share none, so no one provider's limits apply.
 */
export function draftRuntimeModeLimitsInstance<InstanceId extends string>(
  activeInstanceId: InstanceId | undefined,
  multipleModelSelections: ReadonlyArray<{ readonly instanceId: InstanceId }> | null,
): InstanceId | undefined {
  const first = multipleModelSelections?.[0];
  if (multipleModelSelections === null || first === undefined) return activeInstanceId;
  return multipleModelSelections.every((selection) => selection.instanceId === first.instanceId)
    ? first.instanceId
    : undefined;
}

export function resolveRuntimeModeOption(
  mode: RuntimeMode,
  resolve: MessageResolver = mSource,
): {
  mode: RuntimeMode;
  label: string;
  description: string;
  icon: LucideIcon;
  disabledReason?: string;
} {
  const config = runtimeModeConfig[mode];
  return {
    mode,
    ...config,
    label: resolve(config.label),
    description: resolve(config.description),
  };
}

/** Why `mode` is unavailable under `managedPolicy`, or undefined when it is allowed. */
export function runtimeModeDenial(
  managedPolicy: ManagedPolicySummary | undefined,
  mode: RuntimeMode,
  resolve: MessageResolver = mSource,
) {
  const ceiling = managedPolicy?.limits?.maxRuntimeMode;
  if (ceiling === undefined || managedRuntimeModeDenial(managedPolicy, mode) === undefined) {
    return undefined;
  }
  return resolve(
    msg`${{ organization: managedPolicy!.organization }} limits chats to ${{ mode: resolve(runtimeModeConfig[ceiling].label) }}.`,
  );
}

/**
 * `limits` are modes the provider cannot run in the current folder. They stay listed, disabled
 * with the reason; a thread already in one keeps it and shows that reason as its description.
 */
export function resolveRuntimeModeOptions(
  modes: ReadonlyArray<RuntimeMode>,
  managedPolicy: ManagedPolicySummary | undefined,
  resolve: MessageResolver = mSource,
  limits?: ReadonlyArray<ProviderRuntimeModeLimit>,
) {
  return runtimeModeOptions.map((mode) => {
    const option = resolveRuntimeModeOption(mode, resolve);
    const disabledReason =
      runtimeModeDenial(managedPolicy, mode, resolve) ??
      providerRuntimeModeLimitMessage(limits, mode, resolve) ??
      (modes.includes(mode)
        ? undefined
        : resolve(
            mode === "approval-required"
              ? msg("This agent cannot ask for approval. Choose another agent to use Supervised.")
              : msg("This agent cannot use this mode. Choose a different mode."),
          ));
    return disabledReason === undefined ? option : { ...option, disabledReason };
  });
}
