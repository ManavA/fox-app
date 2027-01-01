import { EXAMPLE_AGENT_INSTANCE_ID } from "@t3tools/contracts/sampleProject";
import {
  managedCapabilityDenial,
  type ManagedPolicySummary,
} from "@t3tools/contracts/managedPolicy";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { isProviderAvailable, type ServerProvider } from "@t3tools/contracts/server";
import {
  resolveProjectProviderInstanceEnabled,
  type ServerSettings,
} from "@t3tools/contracts/settings";
import { msg } from "gt-react";

import { getOnboardingProviderState } from "./providerReadiness.logic";

type ComputerSettings = Pick<ServerSettings, "providerInstances" | "projectSettingsOverrides">;

// Ready agents first, then ones that need a sign-in or a look. Never ranked by vendor.
const FOUND_ORDER = { ready: 0, signIn: 1, attention: 2 } as const;
type FoundState = keyof typeof FOUND_ORDER;

const isFoundState = (state: string): state is FoundState => state in FOUND_ORDER;

const ACP_REGISTRY_DRIVER = ProviderDriverKind.make("acpRegistry");
// Dev servers register this free agent (see ProviderInstanceRegistryHydration.ts). It is always
// ready, so it would tell a new machine it is set up; it waits under More agents instead.
const DEV_REPLAY_INSTANCE_ID = ProviderInstanceId.make("devReplay");

/**
 * An agent's state for new threads on this computer. The server also lists agents that only some
 * projects turn on, lists an agent it could not load as off, which Turn on cannot fix, and can pass
 * a CLI whose version it knows is broken.
 */
export function welcomeAgentState(
  provider: ServerProvider,
  settings: ComputerSettings | null | undefined,
) {
  if (!isProviderAvailable(provider)) return "attention";
  if (settings && !resolveProjectProviderInstanceEnabled(settings, null, provider.instanceId)) {
    return "disabled";
  }
  const state = getOnboardingProviderState(provider);
  if (state === "ready" && provider.compatibilityAdvisory?.status === "broken") return "attention";
  // An ACP agent that is not prepared reports the same fields as one still being checked.
  return state === "checking" && provider.driver === ACP_REGISTRY_DRIVER ? "attention" : state;
}

/** These head the Welcome page in this order, whatever their state. */
const FIRST_CLASS_AGENT_DRIVERS = ["claudeAgent", "codex", "antigravity", "cursor"] as const;

/** Grok Build ships with the server, so setting it up is only a sign-in. */
export const isBundledAgent = (driver: string) => driver === "cursor";

const NOTES: Readonly<Record<string, string>> = {
  claudeAgent: msg("Needs a Claude subscription or an Anthropic Console account."),
  codex: msg("Needs a ChatGPT account or an OpenAI API key."),
  antigravity: msg("Runs Gemini models. Needs a Google account."),
  cursor: msg("Needs a Cursor account with a paid Grok Build plan."),
  githubCopilot: msg("Needs a GitHub account with a Copilot plan."),
  opencode: msg("Free models with a limit. No account needed."),
  kiro: msg("Needs a Kiro account."),
  pi: msg("Uses the models that you set up in Pi."),
};

/** What a user has to know before setting the agent up: the models it runs, or the plan it needs. */
export const welcomeAgentNote = (driver: string): string | null => NOTES[driver] ?? null;

const firstClassAgents = (allowed: ReadonlyArray<ServerProvider>) =>
  FIRST_CLASS_AGENT_DRIVERS.flatMap((driver) => {
    const pick =
      allowed.find((provider) => provider.instanceId === driver && provider.driver === driver) ??
      // OpenRouter and DeepSeek run in Claude Code too, but setting them up is not signing in to Claude.
      allowed.find((provider) => provider.driver === driver && provider.vendor === undefined);
    return pick === undefined ? [] : [pick];
  });

const COPILOT_DRIVER = ProviderDriverKind.make("githubCopilot");

/** Welcome cannot install Copilot, so it guides Copilot's sign-in only once the CLI is there. */
export const welcomeGuidesSignIn = (provider: ServerProvider) =>
  provider.driver === COPILOT_DRIVER &&
  provider.installed &&
  provider.auth.status === "unauthenticated" &&
  provider.setup?.canAuthenticate === true;

const OPENCODE_DRIVER = ProviderDriverKind.make("opencode");

/** An OpenCode this computer can install. It needs no account, so installing is its whole setup. */
export const welcomeGuidesInstall = (provider: ServerProvider) =>
  provider.driver === OPENCODE_DRIVER &&
  !provider.installed &&
  provider.setup?.canInstall === true &&
  isProviderAvailable(provider);

/**
 * Whether the Welcome page guides this instance's setup. It guides the first-class rows, a
 * signed-out Copilot and an OpenCode to install, so a second account of a first-class agent, such as `codex-work`, is set up
 * in Settings instead.
 */
export const welcomeGuidesInstance = (
  allowed: ReadonlyArray<ServerProvider>,
  instanceId: ProviderInstanceId,
) =>
  [
    ...firstClassAgents(allowed),
    ...allowed.filter(welcomeGuidesSignIn),
    ...allowed.filter(welcomeGuidesInstall),
  ].some((provider) => provider.instanceId === instanceId);

/**
 * Splits allowed providers into first-class agents (each driver's default instance, else its
 * first), other agents already on the computer, and agents to add. Other groups sort by state,
 * then name. Agents still being checked go with the ones to add, so a slow check drops none.
 * `readyCount` leaves out the dev-only replay agent, which goes with the ones to add.
 */
export function groupWelcomeAgents(
  providers: ReadonlyArray<ServerProvider> | null | undefined,
  settings: ComputerSettings | null | undefined,
  nameOf: (provider: ServerProvider) => string,
  isAllowed: (provider: ServerProvider) => boolean,
) {
  const found: Array<{ readonly provider: ServerProvider; readonly state: FoundState }> = [];
  const available: ServerProvider[] = [];
  const allowed = (providers ?? []).filter(
    (provider) => provider.instanceId !== EXAMPLE_AGENT_INSTANCE_ID && isAllowed(provider),
  );
  const firstClass = firstClassAgents(allowed);
  let checking = providers == null;
  let readyCount = 0;
  for (const provider of allowed) {
    const state = welcomeAgentState(provider, settings);
    const devReplay = provider.instanceId === DEV_REPLAY_INSTANCE_ID;
    if (state === "ready" && !devReplay) readyCount += 1;
    if (state === "checking") checking = true;
    if (firstClass.includes(provider)) continue;
    if (isFoundState(state) && !devReplay) found.push({ provider, state });
    else available.push(provider);
  }
  const byName = (a: ServerProvider, b: ServerProvider) => nameOf(a).localeCompare(nameOf(b));
  found.sort(
    (a, b) => FOUND_ORDER[a.state] - FOUND_ORDER[b.state] || byName(a.provider, b.provider),
  );
  available.sort(byName);
  return {
    checking,
    readyCount,
    firstClass,
    found: found.map((entry) => entry.provider),
    available,
  };
}

/** A CLI the server knows is too old or otherwise broken for T3 Code; Settings updates it. */
export function isBrokenVersion(provider: ServerProvider) {
  return provider.installed && provider.compatibilityAdvisory?.status === "broken";
}

/**
 * A phone joins the primary computer with a pairing code, so setup offers it to a person who may
 * let devices in, unless a policy keeps other devices out.
 */
export function welcomeOffersPhone(input: {
  readonly isPrimary: boolean;
  readonly canPair: boolean;
  readonly policy: ManagedPolicySummary | undefined;
}) {
  return (
    input.isPrimary &&
    input.canPair &&
    managedCapabilityDenial(input.policy, "remoteClients") === undefined
  );
}
