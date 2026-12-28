import { useAtomValue } from "@effect/atom-react";
import { AgentSessionSource } from "@t3tools/contracts/agentSessions";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isManagedDriverAllowed } from "@t3tools/contracts/managedPolicy";
import type { ServerConfig } from "@t3tools/contracts/server";
import { resolveProviderInstanceDisplayName as agentName } from "@t3tools/client-runtime/state/provider-instance-display";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Atom from "effect/reactivity/Atom";
import { groupWelcomeAgents } from "../../../onboarding/welcomePage.logic";
import {
  environmentProvidersIgnoringCheckedAtAtom,
  serverEnvironment,
} from "../../../state/server";

export type WelcomeServerConfig = Pick<
  ServerConfig,
  | "environment"
  | "managedPolicy"
  | "settings"
  | "modelVendors"
  | "supportedModelVendors"
  | "dshSetup"
>;

const welcomeServerConfigAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): WelcomeServerConfig | null => {
    const config = get(serverEnvironment.configValueAtom(environmentId));
    if (config === null) return null;
    const previous = Option.getOrNull(get.self<WelcomeServerConfig | null>());
    if (
      previous !== null &&
      previous.environment === config.environment &&
      previous.managedPolicy === config.managedPolicy &&
      previous.settings === config.settings &&
      previous.modelVendors === config.modelVendors &&
      previous.supportedModelVendors === config.supportedModelVendors &&
      previous.dshSetup === config.dshSetup
    ) {
      return previous;
    }
    return {
      environment: config.environment,
      settings: config.settings,
      ...(config.modelVendors === undefined ? {} : { modelVendors: config.modelVendors }),
      ...(config.supportedModelVendors === undefined
        ? {}
        : { supportedModelVendors: config.supportedModelVendors }),
      ...(config.dshSetup === undefined ? {} : { dshSetup: config.dshSetup }),
      ...(config.managedPolicy !== undefined ? { managedPolicy: config.managedPolicy } : {}),
    };
  }).pipe(Atom.withLabel(`web-welcome-server-config:${environmentId}`)),
);

// Shared by the page (to enable Start) and the agents section, so both agree on what is ready.
export function useWelcomeAgents(environmentId: EnvironmentId) {
  const providers = useAtomValue(environmentProvidersIgnoringCheckedAtAtom(environmentId));
  const serverConfig = useAtomValue(welcomeServerConfigAtom(environmentId));
  const managedPolicy = serverConfig?.managedPolicy;
  return {
    providers,
    serverConfig,
    ...groupWelcomeAgents(providers, serverConfig?.settings, agentName, (provider) =>
      isManagedDriverAllowed(managedPolicy, provider.driver),
    ),
  };
}

export const isImportSource = Schema.is(AgentSessionSource);
