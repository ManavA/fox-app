import { thrownErrorMessage } from "@t3tools/client-runtime/errors";

import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import { signInChoices } from "@t3tools/client-runtime/chatgpt-accounts";
import * as Option from "effect/Option";
import {
  isDiscoveringSignInMethods,
  isProviderSignedIn,
  isProviderSignInActive,
  plaintextStorageQuestion,
  providerAccountStatus,
  providerNames,
  providerSignOutBlocked,
  providerUsesCredentials,
  signsInOutsideApp,
} from "@t3tools/client-runtime/provider-sign-in";
import { isProviderSnapshotHealthy } from "@t3tools/client-runtime/state/provider-instance-display";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  ProviderAuthInteraction,
  ProviderAuthMethod,
  ProviderAuthRespondInput,
  ProviderAuthResponse,
} from "@t3tools/contracts/providerSetup";
import type { ServerProvider } from "@t3tools/contracts/server";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { lazy, Suspense, useRef, useState, type ReactNode } from "react";
import { CheckIcon, ChevronDownIcon, CopyIcon, ExternalLinkIcon } from "lucide-react";

import { useBroadcastModeEnabled } from "../../hooks/useBroadcastMode";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useFinishedToast } from "../../hooks/useFinishedToast";
import { isWebUrl } from "@t3tools/shared/url";
import { ensureLocalApi } from "../../localApi";
import { useEnvironments, usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { textDirection } from "../../textDirection";
import { serverEnvironment } from "../../state/server";
import { usePreparedConnection } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Menu, MenuGroup, MenuGroupLabel, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { SettingsRow } from "./settingsLayout";
import { ProviderAccountActions } from "./ProviderAccountActions";
import { RedactedSensitiveText, redactedPlaceholder } from "./RedactedSensitiveText";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { isLocalConnection, readProviderAuthCallbackMode } from "./providerSignInRouting";

const ProviderAuthTerminal = lazy(() => import("./ProviderAuthTerminal"));

type AccountAction = "start" | "open" | "respond" | "callback" | "cancel" | "signOut";

/** A key the provider can use in place of a sign-in. */
export interface SignInKeyChoice {
  /** Such as "Use API key". */
  readonly action: string;
  /** Such as "Sign in, or use an API key." */
  readonly choice: string;
  readonly onUse: () => void;
}

/** Named before a sign-in so it isn't done on the wrong environment. Null with only one. */
export function useSignInPlace(environmentId: EnvironmentId): string | null {
  const { environments } = useEnvironments();
  if (environments.length < 2) return null;
  return environments.find((entry) => entry.environmentId === environmentId)?.label ?? null;
}

function useSignOutComputer(environmentId: EnvironmentId, label: string): string | null {
  const primaryId = usePrimaryEnvironmentId();
  const connection = Option.getOrNull(usePreparedConnection(environmentId));
  const local = connection === null ? environmentId === primaryId : isLocalConnection(connection);
  return local ? null : label;
}

export function ProviderAuthenticationSection({
  environmentId,
  environmentLabel,
  instanceId,
  provider,
  readOnly,
  justInstalled = false,
  completedDuringSetup = false,
  signInKey,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly instanceId: ProviderInstanceId;
  readonly provider: ServerProvider;
  readonly readOnly: boolean;
  /** The program was installed, which the provider's own next check has yet to report. */
  readonly justInstalled?: boolean;
  readonly signInKey?: SignInKeyChoice | undefined;
  readonly completedDuringSetup?: boolean;
}) {
  const m = useMessages();
  const gt = useGT();
  const target = { environmentId, input: { instanceId } };
  const query = useEnvironmentQuery(
    readOnly || provider.setup?.canAuthenticate === false
      ? null
      : serverEnvironment.providerAuthState(target),
    m,
  );
  const commands = { reportFailure: false, reportDefect: false };
  const start = useAtomCommand(serverEnvironment.startProviderAuth, commands);
  const respond = useAtomCommand(serverEnvironment.respondProviderAuth, commands);
  const complete = useAtomCommand(serverEnvironment.completeProviderAuth, commands);
  const cancel = useAtomCommand(serverEnvironment.cancelProviderAuth, commands);
  const logout = useAtomCommand(serverEnvironment.logoutProviderAuth, commands);
  const [draft, setDraft] = useState({ id: "", values: {} as Record<string, string> });
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<AccountAction | null>(null);
  const [choosingSwitchMethod, setChoosingSwitchMethod] = useState(false);
  const titleRef = useRef<HTMLSpanElement>(null);
  const signOutComputer = useSignOutComputer(environmentId, environmentLabel);
  const pendingRef = useRef(false);
  const terminalQueue = useRef<ProviderAuthRespondInput[]>([]);
  const terminalSending = useRef(false);
  const [setupSignIn, setSetupSignIn] = useState(completedDuringSetup);
  const [observedFlow, setObservedFlow] = useState<string | null>(null);
  const [signedOutFlow, setSignedOutFlow] = useState<{ readonly id: string | null } | null>(null);
  const broadcasting = useBroadcastModeEnabled();
  const auth = query.data;
  const interaction = auth?.interaction;
  const active = isProviderSignInActive(auth);
  if (active && auth?.flowId && auth.flowId !== observedFlow) {
    setObservedFlow(auth.flowId);
  }
  if (observedFlow !== null && auth?.phase === "succeeded" && auth.flowId === observedFlow) {
    setObservedFlow(null);
    setSetupSignIn(true);
  }
  if (setupSignIn && provider.auth.status === "authenticated") setSetupSignIn(false);
  const newSignIn = auth?.phase === "succeeded" && auth.flowId !== signedOutFlow?.id;
  if (signedOutFlow !== null && (provider.auth.status === "unauthenticated" || newSignIn)) {
    setSignedOutFlow(null);
  }
  const signedIn =
    signedOutFlow === null ? setupSignIn || isProviderSignedIn(provider, auth) : newSignIn;
  const isDiscovering = !query.error && isDiscoveringSignInMethods(provider, auth);
  const needsExternalSetup = signsInOutsideApp(provider, auth);
  const usesCredentials = providerUsesCredentials(provider);
  const { name } = providerNames(provider);
  const signInPlace = useSignInPlace(environmentId);
  useFinishedToast(
    { running: active, succeeded: auth?.phase === "succeeded" },
    gt`Signed in to ${{ provider: name }}`,
  );
  const canStart = provider.enabled && provider.installed;
  const methods = signInChoices(auth?.methods ?? []);
  const keyMethod =
    !choosingSwitchMethod && methods.length === 2
      ? methods.find(({ id }) => id === "apiKey")
      : undefined;
  const keyText =
    keyMethod === undefined
      ? signInKey
      : { action: gt`Use API key`, choice: gt`Sign in, or use an API key.` };
  const signInMethods = methods
    .filter((method) => method !== keyMethod)
    .map((method) =>
      broadcasting && method.id.startsWith("chatgpt-profile:")
        ? { ...method, name: redactedPlaceholder(method.name) }
        : method,
    );
  const waitsForBrowser =
    active &&
    auth?.phase === "waiting" &&
    (auth.authorizationUrl !== null ||
      interaction?.type === "browser" ||
      interaction?.type === "deviceCode");
  // The environment works or the browser does; other steps wait for the user, right below.
  const showsProgress = active && (auth?.phase !== "waiting" || waitsForBrowser);
  const accountDescription = active
    ? auth?.phase === "starting"
      ? (auth.message ?? (usesCredentials ? gt`Connecting…` : gt`Starting sign-in…`))
      : waitsForBrowser
        ? gt`Waiting for you to finish in your browser…`
        : ((interaction ? null : auth?.message) ??
          (auth?.phase === "verifying"
            ? usesCredentials
              ? gt`Checking credentials and loading models…`
              : gt`Checking your account…`
            : interaction?.type === "terminal"
              ? gt`Complete sign-in in the terminal below.`
              : interaction?.type === "credentials"
                ? gt`Enter your credentials below.`
                : gt`Choose how to save your sign-in below.`))
    : signedIn
      ? gt`Signed in`
      : signedOutFlow !== null
        ? gt`Not signed in`
        : canStart &&
            keyText &&
            provider.auth.status === "unauthenticated" &&
            (signInPlace === null || needsExternalSetup)
          ? keyText.choice
          : providerAccountStatus(
              provider,
              auth,
              {
                discovering: isDiscovering,
                checking: justInstalled && !provider.installed,
                environment: signInPlace,
              },
              m,
            );
  const problem = error ?? query.error ?? (auth?.phase === "failed" ? auth.message : null);
  const disabled = readOnly || pending !== null || query.error !== null || isDiscovering;
  const draftId = `${auth?.flowId ?? ""}:${interaction?.id ?? ""}`;
  const values = draft.id === draftId ? draft.values : {};
  const url =
    interaction?.type === "browser" || interaction?.type === "deviceCode"
      ? interaction.url
      : auth?.authorizationUrl;

  async function run(
    action: AccountAction,
    command: () => Promise<AtomCommandResult<unknown, unknown>>,
  ) {
    if (pendingRef.current) return false;
    pendingRef.current = true;
    setPending(action);
    setError(null);
    let succeeded = false;
    try {
      const result = await command();
      if (result._tag === "Success") succeeded = true;
      else if (!isAtomCommandInterrupted(result)) {
        const failure = squashAtomCommandFailure(result);
        setError(
          failure instanceof Error
            ? (thrownErrorMessage(failure, m) ?? failure.message)
            : gt`Provider sign-in failed. Try again.`,
        );
      }
    } catch {
      setError(gt`Provider sign-in failed. Try again.`);
    }
    pendingRef.current = false;
    setPending(null);
    return succeeded;
  }

  const signOutBlocked = providerSignOutBlocked(provider);
  const storageQuestion = m(plaintextStorageQuestion(name, environmentLabel));

  async function send(response: ProviderAuthResponse, action: AccountAction = "respond") {
    if (!auth?.flowId || !interaction) return false;
    return run(action, () =>
      respond({
        environmentId,
        input: { instanceId, flowId: auth.flowId!, interactionId: interaction.id, response },
      }),
    );
  }

  async function openBrowser() {
    if (!url || readOnly) return;
    if (!isWebUrl(url)) {
      setError(gt`This sign-in link is not a web address, so it was not opened.`);
      return;
    }
    const requiresConsent = interaction?.type === "browser" && interaction.requiresConsent;
    // Reserve tabs before awaiting consent; browsers block later opens.
    const pending = requiresConsent && !window.desktopBridge ? window.open("", "_blank") : null;
    if (pending) pending.opener = null;
    try {
      if (requiresConsent && !(await send({ type: "browser", action: "accept" }, "open"))) {
        pending?.close();
        return;
      }
      if (pending) pending.location.href = url;
      else await ensureLocalApi().shell.openExternal(url);
      setError(null);
    } catch {
      pending?.close();
      setError(gt`Could not open the sign-in page. Copy the link and open it in your browser.`);
    }
  }

  function updateDraft(name: string, value: string) {
    setDraft({ id: draftId, values: { ...values, [name]: value } });
  }

  function startSignIn(methodId?: string) {
    setChoosingSwitchMethod(false);
    return run("start", () =>
      start({
        environmentId,
        input: {
          instanceId,
          callbackMode: readProviderAuthCallbackMode(environmentId),
          ...(methodId === undefined ? {} : { methodId }),
        },
      }),
    );
  }

  async function signOut(switchAccount: boolean) {
    if (!(await run("signOut", () => logout(target)))) return;
    setSetupSignIn(false);
    setSignedOutFlow({ id: auth?.flowId ?? null });
    if (switchAccount) {
      if (!titleRef.current?.getClientRects().length || titleRef.current.closest("[hidden]"))
        return;
      if (methods.length > 1) setChoosingSwitchMethod(true);
      else await startSignIn();
    } else {
      toastManager.add({ type: "success", title: gt`Signed out of ${{ provider: name }}` });
    }
  }
  const documentationUrl = needsExternalSetup ? provider.setup?.documentationUrl : undefined;
  const email = signedIn && !active && !broadcasting ? provider.auth.email?.trim() : undefined;
  const canSignOut =
    !signOutBlocked && (provider.auth.canLogout ?? provider.setup?.canAuthenticate);

  return (
    <SettingsRow
      title={<span ref={titleRef}>{gt`Account`}</span>}
      description={
        email ? (
          <span className="flex min-w-0 items-baseline gap-1 whitespace-nowrap">
            <T>
              Signed in as <AccountEmail email={email} />
            </T>
          </span>
        ) : (
          <SignInStatus busy={showsProgress}>{accountDescription}</SignInStatus>
        )
      }
      status={
        problem ? (
          <p role="alert" className="text-destructive [overflow-wrap:anywhere]">
            {problem}
          </p>
        ) : undefined
      }
      control={
        query.error ? (
          <Button size="sm" variant="outline" disabled={query.isPending} onClick={query.refresh}>
            {query.isPending ? <Spinner aria-hidden /> : null}
            <T>Retry</T>
          </Button>
        ) : active ? (
          !url && !auth?.flowId ? undefined : (
            <>
              {url ? (
                <>
                  <Button size="sm" disabled={disabled} onClick={() => void openBrowser()}>
                    <T>Open sign-in page</T>
                    {pending === "open" ? <Spinner aria-hidden /> : <ExternalLinkIcon />}
                  </Button>
                  <CopySignInLinkButton
                    url={url}
                    disabled={disabled}
                    onCopy={() => {
                      if (interaction?.type === "browser" && interaction.requiresConsent)
                        void send({ type: "browser", action: "accept" });
                    }}
                    onError={() => setError(gt`Could not copy the sign-in link.`)}
                  />
                </>
              ) : null}
              {auth?.flowId ? (
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={gt`Cancel sign-in`}
                  disabled={disabled}
                  onClick={() =>
                    void run("cancel", () =>
                      cancel({ environmentId, input: { instanceId, flowId: auth.flowId! } }),
                    )
                  }
                >
                  {pending === "cancel" ? <Spinner aria-hidden /> : null}
                  <T>Cancel</T>
                </Button>
              ) : null}
            </>
          )
        ) : needsExternalSetup ? (
          <>
            <Button size="sm" variant="outline" disabled>
              <T>Sign in</T>
            </Button>
            {signInKey ? (
              <Button size="sm" variant="outline" disabled={readOnly} onClick={signInKey.onUse}>
                {signInKey.action}
              </Button>
            ) : null}
            {documentationUrl ? (
              <Button
                size="sm"
                variant="outline"
                render={<a href={documentationUrl} target="_blank" rel="noreferrer" />}
              >
                <T>Open docs</T>
                <ExternalLinkIcon />
              </Button>
            ) : null}
          </>
        ) : (
          <>
            {signedIn ? (
              canSignOut ? (
                <ProviderAccountActions
                  name={name}
                  computer={signOutComputer}
                  sharedCopilot={provider.driver === "githubCopilot"}
                  disabled={readOnly || pending !== null}
                  canSwitch={canStart && provider.setup?.canAuthenticate !== false}
                  onSignOut={(switchAccount) => void signOut(switchAccount)}
                />
              ) : signOutBlocked ? (
                <>
                  <Button size="sm" variant="outline" disabled>
                    <T>Switch account</T>
                  </Button>
                  <Button size="sm" variant="outline" disabled>
                    <T>Sign out</T>
                  </Button>
                  <span className="text-xs text-muted-foreground">{m(signOutBlocked)}</span>
                </>
              ) : null
            ) : provider.setup?.canAuthenticate !== false ? (
              <>
                {keyText ? (
                  <Button
                    size="sm"
                    variant="outline"
                    // Signing in with a key needs the program, while saving one for it doesn't.
                    disabled={readOnly || (keyMethod !== undefined && (disabled || !canStart))}
                    onClick={() => (keyMethod ? startSignIn(keyMethod.id) : signInKey?.onUse())}
                  >
                    {keyText.action}
                  </Button>
                ) : null}
                <StartSignInButton
                  label={
                    auth?.phase === "failed"
                      ? usesCredentials
                        ? gt`Retry connection`
                        : gt`Retry sign-in`
                      : usesCredentials
                        ? gt`Connect`
                        : gt`Sign in`
                  }
                  methods={signInMethods}
                  openAfterSwitch={choosingSwitchMethod}
                  closeSwitchMenu={() => setChoosingSwitchMethod(false)}
                  // Only the next step stands out: not one that waits for another row, or may be done.
                  primary={
                    canStart &&
                    (provider.auth.status === "unauthenticated" ||
                      !isProviderSnapshotHealthy(provider))
                  }
                  pending={pending === "start"}
                  disabled={disabled || !canStart || !auth}
                  onStart={startSignIn}
                />
              </>
            ) : null}
          </>
        )
      }
    >
      {interaction?.type === "terminal" ||
      interaction?.type === "credentials" ||
      interaction?.type === "plaintextStorage" ||
      interaction?.type === "deviceCode" ||
      (url && (interaction?.type === "browser" ? interaction.acceptsCallback : !interaction)) ? (
        <>
          {interaction?.type === "deviceCode" ? (
            <p className="py-2 text-sm text-muted-foreground">
              <T>
                Enter code{" "}
                <code className="select-all font-mono text-foreground">
                  <Var>{interaction.userCode}</Var>
                </code>{" "}
                in your browser.
              </T>
            </p>
          ) : null}
          {interaction?.type === "terminal" ? (
            <div className="py-2">
              <Suspense
                fallback={
                  <p className="text-xs text-muted-foreground">
                    <T>Loading sign-in terminal…</T>
                  </p>
                }
              >
                <ProviderAuthTerminal
                  key={`${auth?.flowId}:${interaction.id}`}
                  output={interaction.output}
                  outputOffset={interaction.outputOffset}
                  onResponse={(response) => {
                    if (readOnly || !auth?.flowId) return;
                    for (
                      let offset = 0;
                      offset < Math.max(1, response.data.length);
                      offset += 4_096
                    ) {
                      terminalQueue.current.push({
                        instanceId,
                        flowId: auth.flowId,
                        interactionId: interaction.id,
                        response: {
                          ...response,
                          data: response.data.slice(offset, offset + 4_096),
                        },
                      });
                    }
                    if (terminalSending.current) return;
                    terminalSending.current = true;
                    void (async () => {
                      while (terminalQueue.current.length > 0) {
                        const input = terminalQueue.current.shift()!;
                        const result = await respond({ environmentId, input });
                        if (result._tag !== "Success") {
                          terminalQueue.current = [];
                          if (!isAtomCommandInterrupted(result))
                            setError(gt`The provider sign-in terminal is no longer available.`);
                          break;
                        }
                      }
                    })()
                      .catch(() => {
                        terminalQueue.current = [];
                        setError(gt`Could not send input to the provider sign-in terminal.`);
                      })
                      .finally(() => {
                        terminalSending.current = false;
                      });
                  }}
                />
              </Suspense>
            </div>
          ) : null}
          {interaction?.type === "credentials" ? (
            <ProviderAuthCredentialsForm
              key={draftId}
              fields={interaction.fields}
              disabled={disabled}
              onSubmit={(credentials) => send({ type: "credentials", values: credentials })}
            />
          ) : null}
          {interaction?.type === "plaintextStorage" ? (
            <div className="grid gap-2 py-2 text-sm text-muted-foreground">
              <p dir={textDirection(storageQuestion)}>{storageQuestion}</p>
              <ProviderAuthPlaintextChoice
                size="sm"
                disabled={disabled}
                onChoose={(allow) => send({ type: "plaintextStorage", allow })}
              />
            </div>
          ) : null}
          {url && (interaction?.type === "browser" ? interaction.acceptsCallback : !interaction) ? (
            <form
              className="grid gap-2 py-2 text-sm leading-normal"
              onSubmit={(event) => {
                event.preventDefault();
                if (!auth?.flowId || !values.callback?.trim()) return;
                void run("callback", () =>
                  complete({
                    environmentId,
                    input: { instanceId, flowId: auth.flowId!, callbackUrl: values.callback! },
                  }),
                ).then((sent) => {
                  if (sent) setDraft({ id: "", values: {} });
                });
              }}
            >
              <label className="grid gap-1">
                {/* Claude Code's remote sign-in ends on claude.ai's code page, not a localhost URL. */}
                {provider.driver === "claudeAgent" ? (
                  gt`Paste the code`
                ) : (
                  <T>If the final localhost page does not load, paste its full URL here.</T>
                )}
                <Input
                  size="sm"
                  id={`provider-callback-${instanceId}`}
                  type={provider.driver === "claudeAgent" ? "password" : "url"}
                  autoComplete="off"
                  value={values.callback ?? ""}
                  disabled={disabled}
                  maxLength={16_384}
                  onChange={(event) => updateDraft("callback", event.target.value)}
                />
              </label>
              <Button
                type="submit"
                size="sm"
                variant="outline"
                className="w-fit"
                disabled={disabled || !values.callback?.trim()}
              >
                {pending === "callback" ? <Spinner aria-hidden /> : null}
                <T>Continue</T>
              </Button>
            </form>
          ) : null}
        </>
      ) : null}
    </SettingsRow>
  );
}

/** An account's address, blurred until it is clicked. */
export function AccountEmail({ email }: { readonly email: string }) {
  const gt = useGT();
  return (
    <RedactedSensitiveText
      key={email}
      value={email}
      ariaLabel={gt`Toggle account email visibility`}
      revealTooltip={gt`Click to reveal email`}
      hideTooltip={gt`Click to hide email`}
      className="max-w-full truncate"
    />
  );
}

/** What a sign-in is doing, with a spinner while it waits on the environment or the browser. */
export function SignInStatus({
  busy,
  children,
}: {
  readonly busy: boolean;
  readonly children: ReactNode;
}) {
  return (
    <span role="status" className="flex items-start gap-1.5">
      {busy ? <Spinner size="xs" aria-hidden className="mt-0.75 shrink-0" /> : null}
      <span className="min-w-0">{children}</span>
    </span>
  );
}

/** For a browser other than the one "Open sign-in page" would use. */
export function CopySignInLinkButton({
  url,
  disabled = false,
  onCopy,
  onError,
}: {
  readonly url: string;
  readonly disabled?: boolean;
  readonly onCopy?: () => void;
  readonly onError: () => void;
}) {
  const gt = useGT();
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    target: {
      target: "Provider sign-in link",
      unavailableMessage: msg("Clipboard API is unavailable while copying Provider sign-in link."),
      failureMessage: msg("Failed to copy Provider sign-in link to the clipboard."),
    },
    onCopy: () => onCopy?.(),
    onError,
  });
  const label = isCopied ? gt`Copied` : gt`Copy sign-in link`;
  return (
    <SharedTooltipTrigger
      render={
        <Button
          aria-label={label}
          size="icon-sm"
          variant="ghost-muted"
          disabled={disabled}
          // Copy during the click to retain clipboard activation; consent must still be
          // recorded before use.
          onClick={() => copyToClipboard(url, undefined)}
        >
          {isCopied ? <CheckIcon /> : <CopyIcon />}
        </Button>
      }
      label={label}
    />
  );
}

/** Starts a sign-in, asking how first when the provider offers several ways. */
function StartSignInButton({
  label,
  methods,
  openAfterSwitch,
  closeSwitchMenu,
  primary,
  pending,
  disabled,
  onStart,
}: {
  readonly label: string;
  readonly methods: ReadonlyArray<ProviderAuthMethod>;
  readonly openAfterSwitch: boolean;
  readonly closeSwitchMenu: () => void;
  readonly primary: boolean;
  readonly pending: boolean;
  readonly disabled: boolean;
  readonly onStart: (methodId?: string) => void;
}) {
  const gt = useGT();
  const [menuOpen, setMenuOpen] = useState(false);
  const variant = primary ? "default" : "outline";
  if (methods.length <= 1) {
    return (
      <Button size="sm" variant={variant} disabled={disabled} onClick={() => onStart()}>
        {pending ? <Spinner aria-hidden /> : null}
        {label}
      </Button>
    );
  }
  return (
    <Menu
      open={openAfterSwitch || menuOpen}
      onOpenChange={(open) => {
        setMenuOpen(open);
        if (!open) closeSwitchMenu();
      }}
    >
      <MenuTrigger disabled={disabled} render={<Button size="sm" variant={variant} />}>
        {label}
        {pending ? <Spinner aria-hidden /> : <ChevronDownIcon />}
      </MenuTrigger>
      <MenuPopup align="end" className="max-w-72">
        <SignInMethodItems label={gt`Sign in with`} methods={methods} onStart={onStart} />
      </MenuPopup>
    </Menu>
  );
}

function SignInMethodItems({
  label,
  methods,
  onStart,
}: {
  readonly label: string;
  readonly methods: ReadonlyArray<ProviderAuthMethod>;
  readonly onStart: (methodId: string) => void;
}) {
  return (
    <MenuGroup>
      <MenuGroupLabel>{label}</MenuGroupLabel>
      {methods.map((method) => (
        <MenuItem key={method.id} onClick={() => onStart(method.id)}>
          <span className="min-w-0">
            {method.name}
            {method.description ? (
              <span className="block text-xs text-pretty text-muted-foreground">
                {method.description}
              </span>
            ) : null}
          </span>
        </MenuItem>
      ))}
    </MenuGroup>
  );
}

/** Whether the provider may save the sign-in in a file without encryption. */
export function ProviderAuthPlaintextChoice({
  size,
  disabled,
  onChoose,
}: {
  readonly size: "xs" | "sm";
  readonly disabled: boolean;
  // The clicked button shows progress until the promise it returns settles.
  readonly onChoose: (allow: boolean) => unknown;
}) {
  const [choosing, setChoosing] = useState<boolean | null>(null);
  const choose = async (allow: boolean) => {
    setChoosing(allow);
    await onChoose(allow);
    setChoosing(null);
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button size={size} variant="outline" disabled={disabled} onClick={() => void choose(true)}>
        {choosing === true ? <Spinner aria-hidden /> : null}
        <T>Save without encryption</T>
      </Button>
      <Button size={size} variant="ghost" disabled={disabled} onClick={() => void choose(false)}>
        {choosing === false ? <Spinner aria-hidden /> : null}
        <T>Don't save</T>
      </Button>
    </div>
  );
}

type CredentialsInteraction = Extract<ProviderAuthInteraction, { type: "credentials" }>;

/**
 * The fields a provider asks for to sign in, such as an API key. Mount it with a key per
 * interaction so a new request starts empty. `onSubmit` resolves true once the provider took
 * the values, which clears the form.
 */
export function ProviderAuthCredentialsForm({
  fields,
  disabled,
  submitLabel,
  onSubmit,
}: {
  readonly fields: CredentialsInteraction["fields"];
  readonly disabled: boolean;
  // Defaults to Connect.
  readonly submitLabel?: string;
  readonly onSubmit: (values: Record<string, string>) => Promise<boolean>;
}) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  return (
    <form
      className="grid gap-2 py-2 text-sm leading-normal"
      onSubmit={(event) => {
        event.preventDefault();
        setSubmitting(true);
        void onSubmit(values).then((sent) => {
          setSubmitting(false);
          if (sent) setValues({});
        });
      }}
    >
      {fields.map((field) => (
        <label key={field.name} className="grid gap-1">
          {field.label}
          <Input
            size="sm"
            type={field.secret ? "password" : "text"}
            autoComplete="off"
            value={values[field.name] ?? ""}
            disabled={disabled}
            maxLength={16_384}
            onChange={(event) => setValues({ ...values, [field.name]: event.target.value })}
          />
        </label>
      ))}
      <Button type="submit" size="sm" className="w-fit" disabled={disabled}>
        {submitting ? <Spinner aria-hidden /> : null}
        {submitLabel ?? <T>Connect</T>}
      </Button>
    </form>
  );
}
