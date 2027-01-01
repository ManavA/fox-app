import { AuthProvidersManageScope, AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isManagedDriverAllowed } from "@t3tools/contracts/managedPolicy";
import {
  type ProviderInstanceConfig,
  type ProviderInstanceId,
  ProviderDriverKind,
} from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  isVendorCliInstallDriver,
  vendorCliInstallCommand,
} from "@t3tools/shared/vendorCliInstall";
import { resolveProviderInstanceDisplayName as agentName } from "@t3tools/client-runtime/state/provider-instance-display";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { Link } from "@tanstack/react-router";
import { ChevronDownIcon, ExternalLinkIcon, PlusIcon, TerminalIcon } from "lucide-react";
import { T, useGT, useMessages, Var } from "gt-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { usePersistEnvironmentProviderInstanceMutation } from "../../../hooks/useSettings";
import { resolveOnboardingProviderLoginCommand } from "../../../onboarding/providerReadiness.logic";
import {
  isBrokenVersion,
  welcomeGuidesInstall,
  welcomeGuidesSignIn,
  welcomeAgentNote,
  welcomeAgentState,
} from "../../../onboarding/welcomePage.logic";
import { openSetupAgent, welcomeSetupStep } from "../../../onboarding/welcomeSetup.logic";
import { useManagedPolicy } from "../../../state/managedPolicy";
import { appAtomRegistry } from "../../../rpc/atomRegistry";
import { serverEnvironment } from "../../../state/server";
import { readEnvironmentScope, useEnvironmentScope } from "../../../state/session";
import { useAtomCommand } from "../../../state/use-atom-command";
import { withProviderEnabled } from "@t3tools/client-runtime/provider-instance-settings";
import { codexCliSwitch } from "@t3tools/client-runtime/codex-cli-switch";
import { offersDsh } from "@t3tools/client-runtime/dsh";
import { offeredModelVendors } from "@t3tools/client-runtime/model-vendors";
import { getProviderSummary } from "@t3tools/client-runtime/provider-status";
import type { ModelVendorId } from "@t3tools/contracts/modelVendor";
import { AddProviderInstanceDialog } from "../../settings/AddProviderInstanceDialog";
import { DshDialog } from "../../settings/DshDialog";
import { ModelVendorDialog } from "../../settings/ModelVendorDialog";
import { useDesktopCliCommand } from "../../settings/CliCommandSettingsRow";
import { AgentInstallTerminal, type AgentTerminalSession } from "../../AgentInstallTerminal";
import { DSH_LABEL, DSH_VENDOR } from "@t3tools/shared/dsh";
import { ProviderInstanceIcon } from "../../chat/ProviderInstanceIcon";
import {
  AgentRowLayout,
  ReadyMark,
  RowIcon,
  SetupAgentRow,
  useWelcomeSetup,
} from "../WelcomeAgentSetup";
import { ACPRegistryIcon } from "../../Icons";
import { Button } from "../../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../../ui/collapsible";
import { toastManager } from "../../ui/toast";
import { cn } from "../../../lib/utils";
import { isImportSource, useWelcomeAgents, type WelcomeServerConfig } from "./useWelcomeAgents";
import { SetupCard } from "./SetupCard";

/**
 * What the setup terminal types for an agent: the vendor's install script, or the CLI's sign-in
 * once installed. Null when the agent has no such command.
 */
function terminalCommandFor(provider: ServerProvider, serverConfig: WelcomeServerConfig | null) {
  if (serverConfig === null) return null;
  const os = serverConfig.environment.platform.os;
  if (provider.installed) {
    return resolveOnboardingProviderLoginCommand(provider, serverConfig.settings, os);
  }
  return isVendorCliInstallDriver(provider.driver)
    ? vendorCliInstallCommand(provider.driver, os)
    : null;
}

const CLAUDE_DRIVER_KIND = ProviderDriverKind.make("claudeAgent");
const OPENCODE_DRIVER_KIND = ProviderDriverKind.make("opencode");
const OPENCODE_INSTALL_PAGE = "https://opencode.ai";
const ACP_REGISTRY_DRIVER_KIND = ProviderDriverKind.make("acpRegistry");

/** The agents: one guided agent open at a time. */
export function AgentsStep({
  environmentId,
  label,
  isPrimary,
  setupInstanceId,
  onImportSourceEnabled,
}: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly isPrimary: boolean;
  readonly setupInstanceId: ProviderInstanceId | undefined;
  // The project scan only reads agents that are on, so turning one on can find more history.
  readonly onImportSourceEnabled: () => void;
}) {
  const { serverConfig, checking, readyCount, firstClass, found, ...agents } =
    useWelcomeAgents(environmentId);
  const showsAccount = (provider: ServerProvider) =>
    provider.auth.status === "authenticated" || welcomeGuidesSignIn(provider);
  const guided = [
    ...firstClass,
    ...found.filter(showsAccount),
    ...agents.available.filter(welcomeGuidesInstall),
  ];
  const unguided = found.filter((provider) => !showsAccount(provider));
  const gt = useGT();
  const managedPolicy = useManagedPolicy(environmentId);
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const persistProviderInstance = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const canOperateTerminal = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const [terminalSession, setTerminalSession] = useState<
    (AgentTerminalSession & { readonly providerInstanceId: ProviderInstanceId }) | null
  >(null);
  const [moreOpen, setMoreOpen] = useState<boolean | null>(null);
  const [addingProvider, setAddingProvider] = useState(false);
  const everyVendor = new Set(
    [...found, ...agents.available].flatMap((provider) => provider.vendor ?? []),
  );
  const [addingVendor, setAddingVendor] = useState<ModelVendorId | null>(null);
  const vendors = offeredModelVendors(serverConfig, managedPolicy).filter(
    ({ id }) => !everyVendor.has(id),
  );
  const [addingDsh, setAddingDsh] = useState(false);
  const dshOffered = offersDsh(serverConfig, managedPolicy) && !everyVendor.has(DSH_VENDOR);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the environment to refresh its provider list when the environment changes
  useEffect(() => {
    void refreshProviders({ environmentId, input: {} });
  }, [environmentId, refreshProviders]);

  // Opened once the finished checks find nothing, since adding an agent is then the task. A first
  // status can be wrong, so this waits for the checks, and a later check never closes it.
  if (moreOpen === null && !checking && found.length === 0 && firstClass.length === 0) {
    setMoreOpen(true);
  }
  const showMore = moreOpen ?? false;
  const acpAllowed = isManagedDriverAllowed(serverConfig?.managedPolicy, ACP_REGISTRY_DRIVER_KIND);
  const settings = serverConfig?.settings;
  const stateOf = (provider: ServerProvider) => welcomeAgentState(provider, settings);
  /** A ChatGPT account instance on the CLI; null for the others, and where it has to stay. */
  const onCodexCli = (provider: ServerProvider, instance: ProviderInstanceConfig | undefined) => {
    const offer =
      instance &&
      codexCliSwitch({
        instanceId: provider.instanceId,
        instance,
        provider,
        policy: managedPolicy,
      });
    return offer?.kind === "ready" ? offer.next : null;
  };
  const setupModeLocked = (provider: ServerProvider) =>
    onCodexCli(provider, settings?.providerInstances[provider.instanceId]) === null;
  const stepOf = (provider: ServerProvider) => {
    const step = welcomeSetupStep(provider, settings, setupModeLocked(provider));
    // With no sign-in command to type, such as Antigravity on an older server, Settings signs in.
    return step === "terminalSignIn" &&
      serverConfig !== null &&
      terminalCommandFor(provider, serverConfig) === null
      ? "done"
      : step;
  };
  // Other rows keep their instance's mode; only a guided row's Set up changes it.
  const terminalStepOf = (provider: ServerProvider) => {
    const step = welcomeSetupStep(provider, settings, true);
    return (step === "terminalInstall" || step === "terminalSignIn") &&
      terminalCommandFor(provider, serverConfig) !== null
      ? step
      : null;
  };
  // Set up reads the computer's latest config, since it can run long after a render.
  const readConfig = () => appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId));

  const openTerminal = (provider: ServerProvider) => {
    const config = readConfig();
    const command = terminalCommandFor(provider, config);
    if (
      command === null ||
      config === null ||
      !readEnvironmentScope(environmentId, AuthTerminalOperateScope)
    ) {
      return;
    }
    setTerminalSession({
      environmentId,
      providerInstanceId: provider.instanceId,
      agent: agentName(provider),
      cwd: config.cwd,
      command,
      keybindings: config.keybindings,
    });
  };

  // Turn on only enables the agent; Set up also moves a ChatGPT account instance to the CLI.
  const turnOn = async (provider: ServerProvider, setUp: boolean) => {
    const config = readConfig();
    if (config === null) return false;
    const instance = config.settings.providerInstances[provider.instanceId] ?? {
      driver: provider.driver,
    };
    const result = await persistProviderInstance({
      operation: "upsert",
      instanceId: provider.instanceId,
      instance: withProviderEnabled(
        (setUp ? onCodexCli(provider, instance) : null) ?? instance,
        true,
      ),
    });
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const cause = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Could not turn on ${{ agent: agentName(provider) }}`,
          ...(cause instanceof Error ? { description: cause.message } : {}),
        });
      }
      return false;
    }
    void refreshProviders({ environmentId, input: { instanceId: provider.instanceId } });
    if (isImportSource(provider.driver)) onImportSourceEnabled();
    return true;
  };

  // Closes the setup terminal only when it belongs to this agent.
  const closeTerminalFor = (instanceId: ProviderInstanceId) => {
    if (terminalSession?.providerInstanceId !== instanceId) return;
    setTerminalSession(null);
    void refreshProviders({ environmentId, input: {} });
  };

  const setup = useWelcomeSetup({
    environmentId,
    setupModeLocked,
    turnOn: (provider) => turnOn(provider, true),
    shouldDropFromQueue: (instanceId) =>
      [...guided, ...unguided].some(
        (provider) =>
          provider.instanceId === instanceId &&
          provider.driver === OPENCODE_DRIVER_KIND &&
          stepOf(provider) === "done",
      ) || ![...guided, ...unguided].some((provider) => provider.instanceId === instanceId),
    onCancel: closeTerminalFor,
  });
  // The one with free models stands in view while the person has no agent, and while it is set up.
  const free = agents.available.filter(
    ({ driver, instanceId }) =>
      driver === OPENCODE_DRIVER_KIND && (readyCount === 0 || setup.queue.includes(instanceId)),
  );
  const available = agents.available.filter((provider) => !free.includes(provider));
  const openCode = [...unguided, ...free].find(({ driver }) => driver === OPENCODE_DRIVER_KIND);
  const canSetUp = canManageProviders && serverConfig !== null;
  const toSetUp = guided.filter((provider) => stepOf(provider) !== "done");
  const needsWork = (instanceId: ProviderInstanceId) =>
    toSetUp.some((provider) => provider.instanceId === instanceId);
  const openId = openSetupAgent(setup.queue);
  const selectedUnguided = unguided.find(({ instanceId }) => instanceId === openId);
  const expandedAgents = selectedUnguided ? [...guided, selectedUnguided] : guided;

  // A chat banner's Set up opens this page to set up its agent; that waits for the agent's status.
  const bannerSetupStartedRef = useRef(false);
  const bannerAgentListed = guided.some((provider) => provider.instanceId === setupInstanceId);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts the Set up a chat banner asked for once the agent's status has loaded
  useEffect(() => {
    if (bannerSetupStartedRef.current || setupInstanceId === undefined) return;
    if (!canSetUp || !bannerAgentListed) return;
    bannerSetupStartedRef.current = true;
    setup.start([setupInstanceId]);
  }, [bannerAgentListed, canSetUp, setup, setupInstanceId]);

  const settingsAction = (provider: ServerProvider, actionLabel: string) => (
    <Button
      size="xs"
      variant="outline"
      aria-label={gt`${{ action: actionLabel }}: ${{ agent: agentName(provider) }}`}
      render={
        <Link
          to="/settings/providers"
          search={{ environmentId, instanceId: provider.instanceId }}
        />
      }
    >
      {actionLabel}
    </Button>
  );

  // Where Fox cannot install OpenCode, it looks again when the person comes back from the page.
  const getOpenCode = (
    <Button
      size="xs"
      variant="outline"
      render={<a href={OPENCODE_INSTALL_PAGE} target="_blank" rel="noreferrer noopener" />}
      onClick={() =>
        window.addEventListener(
          "focus",
          () => void refreshProviders({ environmentId, input: {} }),
          { once: true },
        )
      }
    >
      <ExternalLinkIcon className="size-3.5" />
      {gt`Get OpenCode`}
    </Button>
  );

  // One action per agent, the same in the list and in the grid.
  const actionFor = (provider: ServerProvider) => {
    const state = stateOf(provider);
    const name = agentName(provider);
    const isOpenCode = provider.driver === OPENCODE_DRIVER_KIND;
    if (welcomeGuidesInstall(provider) && state !== "checking") {
      return (
        <Button
          size="xs"
          variant="outline"
          aria-label={gt`Set up ${{ agent: name }}`}
          disabled={!canSetUp}
          onClick={() => setup.start([provider.instanceId])}
        >
          <T>Set up</T>
        </Button>
      );
    }
    if (isOpenCode && state === "install") {
      return (
        <span className="flex gap-1 max-sm:flex-col">
          {getOpenCode}
          <Button
            size="xs"
            variant="outline"
            onClick={() => void refreshProviders({ environmentId, input: {} })}
          >
            {gt`Check again`}
          </Button>
        </span>
      );
    }
    if (state === "disabled") {
      const turnOnButton = (
        <Button
          size="xs"
          variant="outline"
          aria-label={gt`Turn on: ${{ agent: name }}`}
          disabled={!canManageProviders || serverConfig === null}
          onClick={() => void turnOn(provider, false)}
        >
          <T>Turn on</T>
        </Button>
      );
      // The computer does not look for an agent that is off, so both ways stay open.
      return isOpenCode ? (
        <span className="flex gap-1 max-sm:flex-col">
          {getOpenCode}
          {turnOnButton}
        </span>
      ) : (
        turnOnButton
      );
    }
    // Settings updates a broken CLI the way it was installed, including a custom binary path.
    if (isBrokenVersion(provider))
      return settingsAction(provider, gt({ context: "verb, updates an agent CLI" })`Update`);
    const terminalStep = terminalStepOf(provider);
    if (terminalStep !== null) {
      return (
        <TerminalAction
          name={name}
          signIn={terminalStep === "terminalSignIn"}
          disabled={
            terminalSession?.providerInstanceId === provider.instanceId ||
            serverConfig === null ||
            !canOperateTerminal
          }
          onClick={() => openTerminal(provider)}
        />
      );
    }
    return settingsAction(
      provider,
      state === "signIn" ? gt`Sign in` : state === "attention" ? gt`Details` : gt`Set up`,
    );
  };

  const everyAgent = [...firstClass, ...found, ...free, ...available];
  // With rows above it, the fold only adds agents; alone, it is where setup starts.
  const listsAgents = firstClass.length > 0 || found.length > 0;
  const notes = [
    !canOperateTerminal && everyAgent.some((provider) => terminalStepOf(provider) !== null)
      ? gt`This connection cannot control terminals.`
      : null,
    !canManageProviders &&
    (acpAllowed ||
      toSetUp.length > 0 ||
      everyAgent.some((provider) => stateOf(provider) === "disabled"))
      ? gt`This connection cannot manage agents.`
      : null,
  ].filter((note) => note !== null);

  return (
    <>
      <SetupCard>
        {toSetUp.length > 1 && canSetUp && openId === null ? (
          <div className="flex justify-end">
            <Button
              size="xs"
              variant="outline"
              onClick={() => setup.start(toSetUp.map(({ instanceId }) => instanceId))}
            >
              <T>Set up all</T>
            </Button>
          </div>
        ) : null}
        {expandedAgents
          .filter((provider) => !available.includes(provider))
          .map((provider) => (
            <SetupAgentRow
              key={provider.instanceId}
              environmentId={environmentId}
              environmentLabel={label}
              provider={provider}
              settings={settings}
              phase={stepOf(provider)}
              open={openId === provider.instanceId}
              waiting={
                openId !== provider.instanceId &&
                setup.queue.includes(provider.instanceId) &&
                needsWork(provider.instanceId)
              }
              primary={readyCount === 0 && toSetUp[0] === provider && openId === null}
              canSetUp={canSetUp}
              terminalAvailable={
                canOperateTerminal && terminalCommandFor(provider, serverConfig) !== null
              }
              platform={serverConfig?.environment.platform.os ?? "unknown"}
              setup={setup}
              onOpenTerminal={() => openTerminal(provider)}
              settingsLink={(actionLabel) => settingsAction(provider, actionLabel)}
            />
          ))}
        {[
          ...unguided.filter((provider) => provider !== selectedUnguided),
          ...free.filter((provider) => !expandedAgents.includes(provider)),
        ].map((provider) => (
          <AgentRow
            key={provider.instanceId}
            provider={provider}
            state={stateOf(provider)}
            action={actionFor(provider)}
          />
        ))}
        {openCode ? (
          <p className="pl-8 text-xs text-muted-foreground">
            {guided.includes(openCode)
              ? null
              : stateOf(openCode) === "disabled"
                ? `${gt`First get OpenCode and install it, then turn it on.`} `
                : stateOf(openCode) === "install"
                  ? `${gt`OpenCode is not installed yet. Get it, then press Check again.`} `
                  : null}
            {gt`Some free models may learn from what you send. Do not use them for private code.`}
          </p>
        ) : null}
        {checking && firstClass.length === 0 && found.length === 0 ? (
          <p className="text-sm leading-10 text-muted-foreground">
            <T>
              Checking <Var>{label}</Var>…
            </T>
          </p>
        ) : null}
        {notes.map((note) => (
          <p key={note} className="pl-8 text-xs text-muted-foreground">
            {note}
          </p>
        ))}
        <Collapsible open={showMore} onOpenChange={setMoreOpen}>
          <div className="flex items-center gap-3">
            <CollapsibleTrigger className="group flex min-h-10 min-w-0 flex-1 items-center gap-3 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset">
              <RowIcon>
                <PlusIcon className="size-4" />
              </RowIcon>
              <span
                className={cn(
                  "text-sm group-hover:text-foreground",
                  listsAgents ? "text-muted-foreground" : "text-foreground",
                )}
              >
                {listsAgents ? gt`Add more agents` : gt`Set up an agent`}
              </span>
              {showMore ? null : <AgentLogoStack providers={available} acp={acpAllowed} />}
              <ChevronDownIcon className="ml-auto size-4 text-muted-foreground group-data-panel-open:rotate-180" />
            </CollapsibleTrigger>
          </div>
          <CollapsiblePanel>
            <div className="grid grid-cols-1 gap-x-8 sm:grid-cols-2">
              {available.map((provider) => (
                <AgentRow
                  key={provider.instanceId}
                  provider={provider}
                  state={stateOf(provider)}
                  compact
                  action={actionFor(provider)}
                />
              ))}
              {vendors.map((vendor) => (
                <div key={vendor.id} className="flex min-h-9 items-center gap-3">
                  <RowIcon>
                    <ProviderInstanceIcon
                      driverKind={CLAUDE_DRIVER_KIND}
                      vendor={vendor.id}
                      displayName={vendor.label}
                      iconClassName="size-4"
                    />
                  </RowIcon>
                  <div className="min-w-0 flex-1">
                    <span className="block truncate text-sm text-foreground">
                      {vendor.id === "opencode" ? gt`OpenCode models` : vendor.label}
                    </span>
                    <span className="block text-xs text-muted-foreground">
                      {vendor.id === "opencode" ? (
                        <T>Go subscription or pay as you go, with your own key</T>
                      ) : (
                        <T>Pay-as-you-go models, with your own key</T>
                      )}
                    </span>
                  </div>
                  <Button
                    size="xs"
                    variant="outline"
                    aria-label={gt`Add ${{ provider: vendor.label }}`}
                    disabled={!canManageProviders}
                    onClick={() => setAddingVendor(vendor.id)}
                  >
                    {gt({ context: "verb, adds a provider" })`Add`}
                  </Button>
                </div>
              ))}
              {dshOffered ? (
                <div className="flex min-h-9 items-center gap-3">
                  <RowIcon>
                    <ProviderInstanceIcon
                      driverKind={ACP_REGISTRY_DRIVER_KIND}
                      vendor={DSH_VENDOR}
                      displayName={DSH_LABEL}
                      iconClassName="size-4"
                    />
                  </RowIcon>
                  <div className="min-w-0 flex-1">
                    <span className="block truncate text-sm text-foreground">{DSH_LABEL}</span>
                    <span className="block text-xs text-muted-foreground">
                      <T>DeepSeek's own agent, with your own key</T>
                    </span>
                  </div>
                  <Button
                    size="xs"
                    variant="outline"
                    aria-label={gt`Add ${{ provider: DSH_LABEL }}`}
                    disabled={!canManageProviders}
                    onClick={() => setAddingDsh(true)}
                  >
                    {gt({ context: "verb, adds a provider" })`Add`}
                  </Button>
                </div>
              ) : null}
            </div>
            {acpAllowed ? (
              <div className="flex min-h-9 items-center gap-3">
                <RowIcon>
                  <ACPRegistryIcon className="size-4" />
                </RowIcon>
                <span className="min-w-0 flex-1 text-sm text-muted-foreground">
                  <T>More agents in the ACP Registry</T>
                </span>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={!canManageProviders}
                  onClick={() => setAddingProvider(true)}
                >
                  <T>Browse</T>
                </Button>
              </div>
            ) : null}
          </CollapsiblePanel>
        </Collapsible>
        {isPrimary ? <CliPathSetup /> : null}
        {terminalSession !== null ? (
          <AgentInstallTerminal
            key={`${terminalSession.environmentId}:${terminalSession.providerInstanceId}:${terminalSession.command}`}
            session={terminalSession}
            onCommandFinished={() =>
              void refreshProviders({
                environmentId,
                input: { instanceId: terminalSession.providerInstanceId },
              })
            }
            onClose={() => closeTerminalFor(terminalSession.providerInstanceId)}
          />
        ) : null}
        {addingVendor ? (
          <ModelVendorDialog
            environmentId={environmentId}
            environmentLabel={label}
            vendor={addingVendor}
            onClose={() => setAddingVendor(null)}
            onSaved={() => void refreshProviders({ environmentId, input: {} })}
          />
        ) : null}
        {addingDsh ? (
          <DshDialog
            environmentId={environmentId}
            environmentLabel={label}
            onClose={() => setAddingDsh(false)}
            onSaved={() => void refreshProviders({ environmentId, input: {} })}
          />
        ) : null}
        {addingProvider ? (
          <AddProviderInstanceDialog
            open
            environmentId={environmentId}
            environmentLabel={label}
            showMoreProviders
            onOpenChange={setAddingProvider}
            offerChatGptAccount={false}
            onCreated={(_instanceId, driver) => {
              void refreshProviders({ environmentId, input: {} });
              // A new Claude Code, Codex, or Pi instance can bring more history to import.
              if (isImportSource(driver)) onImportSourceEnabled();
            }}
          />
        ) : null}
      </SetupCard>
    </>
  );
}

// A quiet preview of what the fold holds; the names are inside it.
function AgentLogoStack({
  providers,
  acp,
}: {
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly acp: boolean;
}) {
  if (providers.length === 0 && !acp) return null;
  return (
    <span className="flex items-center gap-2 opacity-60 grayscale" aria-hidden>
      {providers.slice(0, 6).map((provider) => (
        <ProviderInstanceIcon
          key={provider.instanceId}
          driverKind={provider.driver}
          vendor={provider.vendor}
          displayName={agentName(provider)}
          iconClassName="size-3.5"
        />
      ))}
      {acp ? <ACPRegistryIcon className="size-3.5" /> : null}
    </span>
  );
}

function TerminalAction({
  name,
  signIn,
  disabled,
  onClick,
}: {
  readonly name: string;
  readonly signIn: boolean;
  readonly disabled: boolean;
  readonly onClick: () => void;
}) {
  const gt = useGT();
  const label = signIn ? gt`Sign in` : gt`Install`;
  return (
    <Button
      size="xs"
      variant="outline"
      aria-label={gt`${{ action: label }}: ${{ agent: name }}`}
      disabled={disabled}
      onClick={onClick}
    >
      <TerminalIcon className="size-3.5" />
      {label}
    </Button>
  );
}

function AgentRow({
  provider,
  state,
  action,
  compact = false,
}: {
  readonly provider: ServerProvider;
  readonly state: ReturnType<typeof welcomeAgentState>;
  readonly action?: ReactNode;
  // A row in the "Add more agents" grid: the button carries the state.
  readonly compact?: boolean;
}) {
  const messages = useMessages();
  const brokenMessage = isBrokenVersion(provider)
    ? (provider.compatibilityAdvisory?.message ?? null)
    : null;
  const note = welcomeAgentNote(provider.driver);
  const detail =
    state === "ready" || state === "checking"
      ? null
      : note !== null && state !== "attention" && brokenMessage === null
        ? messages(note)
        : compact
          ? null
          : state === "attention"
            ? (provider.unavailableReason ??
              brokenMessage ??
              provider.message ??
              getProviderSummary(provider, messages).headline)
            : (brokenMessage ?? getProviderSummary(provider, messages).headline);
  return (
    <AgentRowLayout
      provider={provider}
      compact={compact}
      detail={detail}
      trailing={
        state === "ready" ? (
          <ReadyMark />
        ) : state === "checking" ? (
          <span className="text-xs text-muted-foreground">
            <T>Checking…</T>
          </span>
        ) : (
          action
        )
      }
    />
  );
}

/** The desktop app links `fox-app` on a fresh install; this puts its folder on PATH when it is not. */
function CliPathSetup() {
  const { state, busy, run } = useDesktopCliCommand();
  const setup = state?.pathSetup;
  if (!setup) return null;
  return (
    <div className="flex min-h-10 items-center gap-3">
      <RowIcon>
        <TerminalIcon className="size-4" />
      </RowIcon>
      <p className="min-w-0 flex-1 text-sm text-muted-foreground">
        {setup.added ? (
          <T>
            Added to <Var>{setup.file}</Var>. Open a new terminal to use{" "}
            <code className="font-mono">fox-app</code>.
          </T>
        ) : (
          <T>
            Use <code className="font-mono">fox-app</code> from any terminal. Adds one line to{" "}
            <Var>{setup.file}</Var>.
          </T>
        )}
      </p>
      {setup.added ? null : (
        <Button size="xs" variant="outline" disabled={busy} onClick={() => run("addToPath")}>
          <T>Add to PATH</T>
        </Button>
      )}
    </div>
  );
}
