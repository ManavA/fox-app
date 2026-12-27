import {
  isManagedDriverAllowed,
  type ManagedPolicySummary,
} from "@t3tools/contracts/managedPolicy";
import {
  ProviderDriverKind,
  type ProviderInstanceConfig,
} from "@t3tools/contracts/providerInstance";
import type { ServerConfig } from "@t3tools/contracts/server";
import { DSH_VENDOR, isDshConfig } from "@t3tools/shared/dsh";

import { readProviderConfigText } from "./providerInstanceSettings.ts";

const ACP_DRIVER = ProviderDriverKind.make("acpRegistry");

/** Whether an environment can find and add DeepSeek Harness (dsh) by name. */
export const offersDsh = (
  config: Pick<ServerConfig, "dshSetup"> | null | undefined,
  policy: ManagedPolicySummary | undefined,
) => config?.dshSetup === true && isManagedDriverAllowed(policy, ACP_DRIVER);

export const isDshInstance = (instance: Pick<ProviderInstanceConfig, "driver" | "config">) =>
  instance.driver === ACP_DRIVER && isDshConfig(instance.config);

/** Whose mark an instance shows instead of its driver's; undefined for the driver's own. */
export const instanceVendor = (
  instance: Pick<ProviderInstanceConfig, "driver" | "config">,
): string | undefined =>
  isDshInstance(instance)
    ? DSH_VENDOR
    : (readProviderConfigText(instance.config, "vendor") ?? undefined);
