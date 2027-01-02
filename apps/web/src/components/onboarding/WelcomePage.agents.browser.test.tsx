import { RegistryContext } from "@effect/atom-react";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  AuthTerminalOperateScope,
  type AuthSessionState,
} from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderAuthState, ProviderInstallState } from "@t3tools/contracts/providerSetup";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { userEvent } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { act, render } from "../../../test/render";

type SessionResult = AsyncResult.AsyncResult<AuthSessionState, Error>;
type Live<A> = Atom.Writable<AsyncResult.AsyncResult<A | null, never>>;
const state = vi.hoisted(() => ({
  session: null as unknown,
  providers: null as unknown,
  config: null as unknown,
  installs: new Map<string, unknown>(),
  auths: new Map<string, unknown>(),
  refreshProviders: vi.fn(),
  mutateProviderInstance: vi.fn(),
  startProviderInstall: vi.fn(),
  cancelProviderInstall: vi.fn(),
  startProviderAuth: vi.fn(),
  respondProviderAuth: vi.fn(),
  completeProviderAuth: vi.fn(),
  cancelProviderAuth: vi.fn(),
  logoutProviderAuth: vi.fn(),
  openTerminal: vi.fn(),
  writeTerminal: vi.fn(),
  closeTerminal: vi.fn(),
  openExternal: vi.fn(),
  computer: null as unknown,
  turnOnComputerControl: vi.fn(),
  updateServerSettings: vi.fn(),
}));

vi.mock(import("../../onboarding/firstRun"), async (original) => ({
  ...(await original()),
  completeOnboarding: async () => {},
}));

vi.mock(import("../../env"), () => ({ isElectron: true }));

vi.mock(import("@t3tools/client-runtime/state/session"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    createEnvironmentSessionAtoms: ((runtime: never) => ({
      ...actual.createEnvironmentSessionAtoms(runtime),
      sessionStateAtom: () => state.session,
    })) as never,
  };
});
vi.mock(import("../../cloud/publicConfig"), async (original) => ({
  ...(await original()),
  hasCloudPublicConfig: () => false,
}));
vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironmentIdentities: (() => [{ environmentId: "primary", label: "primary" }]) as never,
  usePrimaryEnvironmentId: (() => "primary") as never,
}));
vi.mock(import("../../localApi"), async (original) => ({
  ...(await original()),
  ensureLocalApi: (() => ({
    shell: { openExternal: state.openExternal },
    persistence: { getClientSettings: async () => null },
  })) as never,
}));
// Each instance's install and sign-in stream, which a test drives by setting its atom.
function liveAtom(map: Map<string, unknown>, instanceId: string) {
  let atom = map.get(instanceId);
  if (atom === undefined) {
    atom = Atom.make(AsyncResult.success(null)).pipe(Atom.keepAlive);
    map.set(instanceId, atom);
  }
  return atom;
}
vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  type Target = { input: { instanceId: string } };
  return {
    ...actual,
    environmentProvidersIgnoringCheckedAtAtom: (() => state.providers) as never,
    serverEnvironment: {
      ...actual.serverEnvironment,
      providersValueAtom: (() => state.providers) as never,
      configValueAtom: (() => state.config) as never,
      providerInstallState: ((target: Target) =>
        liveAtom(state.installs, target.input.instanceId)) as never,
      providerAuthState: ((target: Target) =>
        liveAtom(state.auths, target.input.instanceId)) as never,
      refreshProviders: "refreshProviders" as never,
      mutateProviderInstance: "mutateProviderInstance" as never,
      updateSettings: "updateServerSettings" as never,
      startProviderInstall: "startProviderInstall" as never,
      cancelProviderInstall: "cancelProviderInstall" as never,
      startProviderAuth: "startProviderAuth" as never,
      respondProviderAuth: "respondProviderAuth" as never,
      completeProviderAuth: "completeProviderAuth" as never,
      cancelProviderAuth: "cancelProviderAuth" as never,
      logoutProviderAuth: "logoutProviderAuth" as never,
    },
  };
});
vi.mock(import("../../state/computerControl"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    computerControlEnvironment: {
      ...actual.computerControlEnvironment,
      status: (() => state.computer) as never,
      turnOn: "turnOnComputerControl" as never,
    },
  };
});
vi.mock(import("../../state/terminal"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    terminalEnvironment: {
      ...actual.terminalEnvironment,
      open: "openTerminal",
      write: "writeTerminal",
      close: "closeTerminal",
    } as never,
  };
});
vi.mock(import("../ThreadTerminalDrawer"), async (original) => ({
  ...(await original()),
  TerminalViewport: () => <div />,
}));
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: string) =>
    typeof command === "string"
      ? state[command as keyof typeof state]
      : vi.fn().mockResolvedValue(AsyncResult.success(undefined))) as never,
}));

import { createLocalApi } from "../../localApi";
import { setupStepKey } from "../../onboarding/welcomeState";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { toastManager } from "../ui/toast";
import { MacPermissionsTile } from "./steps/MacPermissionsTile";
import { WelcomePage } from "./WelcomePage";

const primaryId = EnvironmentId.make("primary");
const CANNOT_INSTALL = { canInstall: false, canAuthenticate: false } as const;
const CAN_SET_UP = { canInstall: true, canAuthenticate: true } as const;
const NO_CHATGPT_CONNECTION = /Sign in with ChatGPT|Continue with ChatGPT|ChatGPT account|sharing/i;

function agent(
  id: "claudeAgent" | "codex" | "antigravity" | "cursor" | "opencode",
  displayName: string,
  overrides: Partial<ServerProvider> = {},
): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(id),
    driver: ProviderDriverKind.make(id),
    displayName,
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-12-01T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    setup: CAN_SET_UP,
    ...overrides,
  };
}
const notInstalled = { installed: false, status: "error", auth: { status: "unknown" } } as const;
const signedOut = { status: "error", auth: { status: "unauthenticated" } } as const;
const chatGptPaths = { runtimePaths: { homePath: "/home/me/.codex", shadowHomePath: null } };

function install(overrides: Partial<ProviderInstallState>): ProviderInstallState {
  return {
    driver: ProviderDriverKind.make("codex"),
    operationId: "install",
    phase: "downloading",
    downloadedBytes: 0,
    totalBytes: null,
    version: null,
    installedVersion: null,
    canRemove: false,
    message: null,
    ...overrides,
  };
}

function signIn(instanceId: string, overrides: Partial<ProviderAuthState>): ProviderAuthState {
  return {
    instanceId: ProviderInstanceId.make(instanceId),
    phase: "waiting",
    flowId: `${instanceId}-flow`,
    authorizationUrl: null,
    expiresAt: null,
    message: null,
    methods: [],
    ...overrides,
  };
}

const setProviders = (providers: ReadonlyArray<ServerProvider>) =>
  appAtomRegistry.set(state.providers as Atom.Writable<ReadonlyArray<ServerProvider>>, providers);
const setInstall = (instanceId: string, value: ProviderInstallState) =>
  appAtomRegistry.set(
    liveAtom(state.installs, instanceId) as Live<ProviderInstallState>,
    AsyncResult.success(value),
  );
const setAuth = (instanceId: string, value: ProviderAuthState) =>
  appAtomRegistry.set(
    liveAtom(state.auths, instanceId) as Live<ProviderAuthState>,
    AsyncResult.success(value),
  );

function pageText() {
  return document.body.textContent ?? "";
}

function button(label: string) {
  const found = [...document.querySelectorAll("button")].find(
    (element) =>
      element.textContent?.trim() === label || element.getAttribute("aria-label") === label,
  );
  if (!found) throw new Error(`Missing button: ${label}`);
  return found;
}

function screenInput(label: string) {
  const found = document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
  if (!found) throw new Error(`Missing input: ${label}`);
  return found;
}

async function setUpEach() {
  const count = [...document.querySelectorAll("button")].filter(
    (item) => item.textContent?.trim() === "Set up",
  ).length;
  for (let index = 0; index < count; index += 1) {
    const next = [...document.querySelectorAll("button")].find(
      (item) => item.textContent?.trim() === "Set up",
    );
    if (next) await act(async () => next.click());
  }
}

async function click(label: string) {
  const target = button(label);
  expect(target.disabled).toBe(false);
  await act(async () => target.click());
}

// The mocked modules read `state`, so every test starts by replacing all of it.
// Antigravity is off until turned on; these computers have it on unless a test says otherwise.
const ANTIGRAVITY_ON = {
  [ProviderInstanceId.make("antigravity")]: {
    driver: ProviderDriverKind.make("antigravity"),
    enabled: true,
  },
};

function setup(
  providers: ReadonlyArray<ServerProvider>,
  providerInstances: object = ANTIGRAVITY_ON,
  extraScopes: AuthSessionState["scopes"] = [],
) {
  const session: AuthSessionState = {
    authenticated: true,
    scopes: [
      AuthOrchestrationReadScope,
      AuthOrchestrationOperateScope,
      AuthProvidersManageScope,
      AuthTerminalOperateScope,
      ...extraScopes,
    ],
    auth: {
      policy: "remote-reachable",
      bootstrapMethods: ["one-time-token"],
      sessionMethods: ["bearer-access-token"],
      sessionCookieName: "t3_session",
    },
  };
  state.session = Atom.make<SessionResult>(AsyncResult.success(session)).pipe(Atom.keepAlive);
  state.providers = Atom.make<ReadonlyArray<ServerProvider>>(providers).pipe(Atom.keepAlive);
  state.config = Atom.make({
    cwd: "/Users/dev",
    environment: { platform: { os: "darwin" }, capabilities: { terminalHost: "available" } },
    keybindings: [],
    settings: { providerInstances, projectSettingsOverrides: {} },
    modelVendors: true,
    supportedModelVendors: ["openrouter", "opencode", "deepseek"],
    dshSetup: true,
  }).pipe(Atom.keepAlive);
  state.installs.clear();
  state.auths.clear();
  const ok = AsyncResult.success(undefined);
  for (const command of [
    state.refreshProviders,
    state.mutateProviderInstance,
    state.cancelProviderInstall,
    state.respondProviderAuth,
    state.completeProviderAuth,
    state.cancelProviderAuth,
    state.openTerminal,
    state.writeTerminal,
    state.closeTerminal,
  ]) {
    command.mockReset().mockResolvedValue(ok);
  }
  state.startProviderInstall
    .mockReset()
    .mockImplementation(async ({ input }: { input: { instanceId: string } }) => {
      const started = install({ operationId: `${input.instanceId}-install` });
      setInstall(input.instanceId, started);
      return AsyncResult.success(started);
    });
  state.startProviderAuth.mockReset();
  state.openExternal.mockReset().mockResolvedValue(undefined);
}

// Each sign-in starts with the interaction the test gives that agent.
function signInsStartWith(interactions: Record<string, Partial<ProviderAuthState>>) {
  state.startProviderAuth.mockImplementation(
    async ({ input }: { input: { instanceId: string } }) => {
      const started = signIn(input.instanceId, interactions[input.instanceId] ?? {});
      setAuth(input.instanceId, started);
      return AsyncResult.success(started);
    },
  );
}

async function mountWelcome() {
  localStorage.setItem(setupStepKey(primaryId), JSON.stringify("agents"));
  return render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <WelcomePage environmentId={primaryId} onDone={() => {}} />
    </RegistryContext.Provider>,
  );
}

it("lets the owner keep work running before leaving setup", async () => {
  setup([], undefined, [AuthSettingsWriteScope]);
  state.updateServerSettings.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  const setQuitAction = vi.fn(async () => {});
  vi.stubGlobal("desktopBridge", {
    getQuitSetting: async () => ({ supported: true, action: "ask", background: false }),
    setQuitAction,
  });
  using _bridge = { [Symbol.dispose]: () => vi.unstubAllGlobals() };
  await using screen = await mountWelcome();
  await screen.getByRole("switch", { name: "Keep my work running when I quit Fox" }).click();
  await vi.waitFor(() => expect(setQuitAction).toHaveBeenCalledExactlyOnceWith("keep"));
  expect(state.updateServerSettings).toHaveBeenCalledExactlyOnceWith({
    environmentId: primaryId,
    input: { patch: { terminalHost: true } },
  });
});

it("offers the native permission card during first setup on a Mac", async () => {
  setup([], undefined, [AuthSettingsWriteScope]);
  state.computer = Atom.make(
    AsyncResult.success({ availability: "ready", platform: "darwin", approved: true }),
  );
  const openMacPermissions = vi.fn(async () => true);
  vi.stubGlobal("desktopBridge", {
    readMacPermissions: async () => ({
      permissions: [{ id: "accessibility", granted: false, optional: false }],
      needsRestart: false,
    }),
    openMacPermissions,
  });
  using _bridge = {
    [Symbol.dispose]: () => {
      vi.unstubAllGlobals();
      localStorage.removeItem("t3code:mac-permissions-seen");
    },
  };
  await using screen = await mountWelcome();
  await expect
    .element(screen.getByRole("heading", { name: "Permissions of this Mac" }))
    .toBeVisible();
  await screen.getByRole("button", { name: "Grant: Permissions of this Mac" }).click();
  await vi.waitFor(() =>
    expect(openMacPermissions).toHaveBeenCalledExactlyOnceWith("accessibility"),
  );
});

const claudeBrowser = (acceptsCallback: boolean): Partial<ProviderAuthState> => ({
  methods: [
    { id: "claudeai", name: "Claude subscription", description: null, type: "agent" },
    { id: "console", name: "Anthropic Console", description: null, type: "agent" },
    { id: "sso", name: "Single sign-on", description: null, type: "agent" },
  ],
  interaction: {
    type: "browser",
    id: "browser",
    url: "https://claude.ai/oauth/authorize?code=true",
    requiresConsent: false,
    acceptsCallback,
  },
});
const codexDeviceCode: Partial<ProviderAuthState> = {
  interaction: {
    type: "deviceCode",
    id: "device",
    url: "https://auth.openai.com/codex/device",
    userCode: "K7QF-2MXD",
  },
};

it("starts with three closed rows, then installs every agent at once and opens the first", async () => {
  setup([
    agent("antigravity", "Antigravity", notInstalled),
    agent("codex", "Codex", notInstalled),
    agent("claudeAgent", "Claude Code", notInstalled),
  ]);
  await using _screen = await mountWelcome();

  expect(pageText()).toContain(
    "An agent is a program that reads and changes your code when you ask.",
  );
  const names = [...document.querySelectorAll("span.font-medium")].map((node) => node.textContent);
  expect(names.slice(0, 3)).toEqual(["Claude Code", "Codex", "Antigravity"]);
  expect(state.startProviderInstall).not.toHaveBeenCalled();

  await setUpEach();
  await vi.waitFor(() => expect(state.startProviderInstall).toHaveBeenCalledTimes(3));
  expect(pageText()).toContain("Install Claude Code");
  expect(pageText()).toContain("Step 1 of 2");
  await act(async () => {
    setInstall(
      "codex",
      install({ operationId: "codex-install", downloadedBytes: 96e6, totalBytes: 160e6 }),
    );
  });
  // Codex waits its turn, and its row still shows its install.
  expect(pageText()).toContain("Installing · 96 of 160 MB");
  // Installs go on while another step is open.
  await click("Continue");
  expect(pageText()).toContain("Open a folder");
  await click("Back");
  expect(pageText()).toContain("Installing · 96 of 160 MB");
  expect(state.cancelProviderInstall).not.toHaveBeenCalled();
  await click("Show command");
  expect(pageText()).toContain("curl -fsSL https://claude.ai/install.sh | bash");
  expect(pageText()).not.toMatch(NO_CHATGPT_CONNECTION);
});

it("signs in to Claude Code with a pasted code, opening claude.ai only when asked", async () => {
  setup([
    agent("claudeAgent", "Claude Code", signedOut),
    agent("codex", "Codex", notInstalled),
    agent("antigravity", "Antigravity", notInstalled),
  ]);
  signInsStartWith({ claudeAgent: claudeBrowser(true) });
  await using _screen = await mountWelcome();

  await click("Set up Claude Code");
  await vi.waitFor(() => expect(state.startProviderAuth).toHaveBeenCalledOnce());
  expect(state.startProviderAuth.mock.calls[0]![0].input).toEqual({
    instanceId: "claudeAgent",
    callbackMode: "client",
  });
  await vi.waitFor(() => expect(pageText()).toContain("Step 2 of 3"));
  expect(pageText()).toContain("Installed · 1.0.0");
  expect(pageText()).toContain("This opens claude.ai in a new tab.");
  expect(state.openExternal).not.toHaveBeenCalled();
  expect(state.startProviderInstall).not.toHaveBeenCalled();

  await click("Open claude.ai");
  expect(state.openExternal).toHaveBeenCalledWith("https://claude.ai/oauth/authorize?code=true");
  expect(pageText()).toContain("claude.ai opened");
  expect(pageText()).toContain("Step 3 of 3");
  await userEvent.type(screenInput("Code from claude.ai"), "pasted-code#state");
  await click("Finish");
  expect(state.completeProviderAuth).toHaveBeenCalledWith({
    environmentId: primaryId,
    input: {
      instanceId: "claudeAgent",
      flowId: "claudeAgent-flow",
      callbackUrl: "pasted-code#state",
    },
  });

  await act(async () => {
    setAuth("claudeAgent", signIn("claudeAgent", { phase: "succeeded" }));
    setProviders([
      agent("claudeAgent", "Claude Code", { auth: { status: "authenticated", label: "Max plan" } }),
      agent("codex", "Codex", notInstalled),
      agent("antigravity", "Antigravity", notInstalled),
    ]);
  });
  expect(pageText()).toContain("1 agent is ready.");
  expect(pageText()).toContain("Max plan");
  expect(state.openExternal).toHaveBeenCalledOnce();
});

it("offers a copyable sign-in link when the browser blocks the pop-up", async () => {
  setup([agent("claudeAgent", "Claude Code", signedOut), agent("codex", "Codex")]);
  signInsStartWith({ claudeAgent: claudeBrowser(true) });
  state.openExternal.mockImplementation(createLocalApi().shell.openExternal);
  await using _screen = await mountWelcome();
  using _blockedPopup = vi.spyOn(window, "open").mockReturnValue(null);
  using writeText = vi
    .spyOn(navigator.clipboard, "writeText")
    .mockRejectedValueOnce(new Error("Denied."));
  using _execCommand = vi.spyOn(document, "execCommand").mockReturnValue(false);
  using copyFailed = vi.spyOn(console, "error").mockImplementation(() => {});

  await click("Set up Claude Code");
  await vi.waitFor(() => expect(pageText()).toContain("This opens claude.ai in a new tab."));
  await click("Open claude.ai");
  await vi.waitFor(() => expect(pageText()).toContain("Could not open the sign-in page."));
  await click("Copy link");
  await vi.waitFor(() => expect(copyFailed).toHaveBeenCalled());
  expect(document.querySelector('input[aria-label="Code from claude.ai"]')).toBeNull();

  writeText.mockResolvedValue(undefined);
  await click("Copy link");
  await vi.waitFor(() => screenInput("Code from claude.ai"));
  expect(writeText).toHaveBeenLastCalledWith("https://claude.ai/oauth/authorize?code=true");
  // The row still says what to do with the copied link.
  expect(pageText()).toContain("Copy the link and open it in your browser.");
  expect(pageText()).not.toContain("claude.ai opened");
});

it("keeps the completed browser sign-in selected until Next agent is pressed", async () => {
  setup([
    agent("claudeAgent", "Claude Code", signedOut),
    agent("codex", "Codex", signedOut),
    agent("antigravity", "Antigravity"),
  ]);
  signInsStartWith({ claudeAgent: claudeBrowser(true), codex: codexDeviceCode });
  await using _screen = await mountWelcome();

  await click("Set up all");
  await vi.waitFor(() => expect(pageText()).toContain("Sign in at claude.ai"));
  expect(pageText()).toContain("Installed · up next");
  expect(state.startProviderAuth).toHaveBeenCalledOnce();

  await act(async () => {
    setAuth("claudeAgent", signIn("claudeAgent", { phase: "succeeded" }));
    setProviders([
      agent("claudeAgent", "Claude Code"),
      agent("codex", "Codex", signedOut),
      agent("antigravity", "Antigravity"),
    ]);
  });
  await vi.waitFor(() => expect(pageText()).toContain("Signed in"));
  expect(state.startProviderAuth).toHaveBeenCalledOnce();
  await click("Next agent");
  await vi.waitFor(() => expect(state.startProviderAuth).toHaveBeenCalledTimes(2));
  await vi.waitFor(() => expect(pageText()).toContain("K7QF-2MXD"));
  expect(pageText()).toContain("Copy your code");
  await click("Copy code");
  expect(pageText()).toContain("Enter it at auth.openai.com");
  expect(pageText()).toContain(
    "First time? Turn on device code sign-in in ChatGPT security settings.",
  );
  expect(state.openExternal).not.toHaveBeenCalled();
  await click("Open auth.openai.com");
  expect(state.openExternal).toHaveBeenCalledWith("https://auth.openai.com/codex/device");
  expect(pageText()).toContain("This page updates when you are done.");
  expect(pageText()).not.toMatch(NO_CHATGPT_CONNECTION);
});

it("keeps one selected agent signed in when switching accounts fails", async () => {
  setup([agent("claudeAgent", "Claude Code", signedOut), agent("codex", "Codex")]);
  signInsStartWith({ claudeAgent: claudeBrowser(true) });
  state.logoutProviderAuth
    .mockReset()
    .mockResolvedValue(AsyncResult.failure(Cause.fail(new Error("The agent could not sign out."))));
  await using _screen = await mountWelcome();
  await click("Set up Claude Code");
  await vi.waitFor(() => expect(pageText()).toContain("Sign in at claude.ai"));
  await act(async () => setAuth("claudeAgent", signIn("claudeAgent", { phase: "succeeded" })));
  await click("Switch account");
  expect(pageText()).toContain("Sign out of Claude Code?");
  expect(pageText()).toContain(
    "This may also sign you out of Claude Code in the command line on this computer.",
  );
  await click("Cancel");
  expect(state.logoutProviderAuth).not.toHaveBeenCalled();
  await click("Switch account");
  const dialog = document.querySelector('[role="alertdialog"]');
  const confirm = [...(dialog?.querySelectorAll("button") ?? [])].find(
    (button) => button.textContent?.trim() === "Switch account",
  );
  expect(confirm).toBeDefined();
  await act(async () => confirm?.click());
  await vi.waitFor(() => expect(pageText()).toContain("The agent could not sign out."));
  expect(pageText()).toContain("Signed in");
  expect(state.startProviderAuth).toHaveBeenCalledOnce();
});

it("has two steps when the sign-in page finishes the sign-in on this machine", async () => {
  setup([agent("claudeAgent", "Claude Code", signedOut), agent("codex", "Codex")]);
  signInsStartWith({ claudeAgent: claudeBrowser(false) });
  await using _screen = await mountWelcome();

  await click("Set up Claude Code");
  await vi.waitFor(() => expect(pageText()).toContain("Step 2 of 2"));
  expect(pageText()).not.toContain("Paste the code");
  await click("Open claude.ai");
  expect(pageText()).toContain("Finish signing in at claude.ai.");
});

it("shows why an install failed and tries again", async () => {
  setup([agent("claudeAgent", "Claude Code", notInstalled), agent("codex", "Codex")]);
  await using _screen = await mountWelcome();

  await click("Set up Claude Code");
  await vi.waitFor(() => expect(state.startProviderInstall).toHaveBeenCalledOnce());
  await act(async () =>
    setInstall(
      "claudeAgent",
      install({ operationId: "claudeAgent-install", phase: "failed", message: "No network." }),
    ),
  );
  await vi.waitFor(() => expect(pageText()).toContain("No network."));
  await click("Try again");
  await vi.waitFor(() => expect(state.startProviderInstall).toHaveBeenCalledTimes(2));
});

it("offers the server's other sign-in methods and a terminal, and restarts with the one picked", async () => {
  setup([agent("claudeAgent", "Claude Code", signedOut), agent("codex", "Codex")]);
  signInsStartWith({ claudeAgent: claudeBrowser(true) });
  await using _screen = await mountWelcome();

  await click("Set up Claude Code");
  await vi.waitFor(() => expect(pageText()).toContain("Sign in at claude.ai"));
  expect(pageText()).not.toContain("Anthropic Console");
  await click("Other ways to sign in");
  button("Single sign-on");
  button("Use a terminal");
  await click("Anthropic Console");
  await vi.waitFor(() => expect(state.startProviderAuth).toHaveBeenCalledTimes(2));
  expect(state.cancelProviderAuth).toHaveBeenCalledOnce();
  expect(state.startProviderAuth.mock.calls[1]![0].input.methodId).toBe("console");
});

it("stops a sign-in that was still starting when setup is cancelled", async () => {
  setup([agent("claudeAgent", "Claude Code", signedOut), agent("codex", "Codex")]);
  const started = Promise.withResolvers<unknown>();
  state.startProviderAuth.mockReturnValue(started.promise);
  await using _screen = await mountWelcome();

  await click("Set up Claude Code");
  await vi.waitFor(() => expect(state.startProviderAuth).toHaveBeenCalledOnce());
  await click("Cancel setup: Claude Code");
  expect(state.cancelProviderAuth).not.toHaveBeenCalled();
  await act(async () => started.resolve(AsyncResult.success(signIn("claudeAgent", {}))));
  await vi.waitFor(() =>
    expect(state.cancelProviderAuth).toHaveBeenCalledWith({
      environmentId: primaryId,
      input: { instanceId: "claudeAgent", flowId: "claudeAgent-flow" },
    }),
  );
});

it("keeps the sign-in a second Set up was given when the cancelled start answers late", async () => {
  setup([agent("claudeAgent", "Claude Code", signedOut), agent("codex", "Codex")]);
  const first = Promise.withResolvers<unknown>();
  const second = Promise.withResolvers<unknown>();
  state.startProviderAuth.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  await using _screen = await mountWelcome();

  await click("Set up Claude Code");
  await vi.waitFor(() => expect(state.startProviderAuth).toHaveBeenCalledOnce());
  await click("Cancel setup: Claude Code");
  await click("Set up Claude Code");
  await vi.waitFor(() => expect(state.startProviderAuth).toHaveBeenCalledTimes(2));
  // The server gives the running flow to both starts.
  const flow = AsyncResult.success(signIn("claudeAgent", {}));
  await act(async () => first.resolve(flow));
  await act(async () => second.resolve(flow));
  expect(state.cancelProviderAuth).not.toHaveBeenCalled();
});

it("stops an install that was still starting when setup is cancelled", async () => {
  setup([agent("claudeAgent", "Claude Code", notInstalled), agent("codex", "Codex")]);
  const started = Promise.withResolvers<unknown>();
  state.startProviderInstall.mockReturnValueOnce(started.promise);
  await using _screen = await mountWelcome();

  await click("Set up Claude Code");
  await vi.waitFor(() => expect(state.startProviderInstall).toHaveBeenCalledOnce());
  await click("Cancel setup: Claude Code");
  expect(state.cancelProviderInstall).not.toHaveBeenCalled();
  await act(async () =>
    started.resolve(AsyncResult.success(install({ operationId: "claudeAgent-install" }))),
  );
  await vi.waitFor(() =>
    expect(state.cancelProviderInstall).toHaveBeenCalledWith({
      environmentId: primaryId,
      input: { instanceId: "claudeAgent", operationId: "claudeAgent-install" },
    }),
  );
});

it("shows why an install could not start, and never treats or stops another instance's install as its own", async () => {
  setup([agent("codex", "Codex", notInstalled), agent("claudeAgent", "Claude Code")]);
  const busy = "Another Codex install is running on this computer. Try again when it finishes.";
  state.startProviderInstall.mockResolvedValueOnce(
    AsyncResult.failure(Cause.fail(new Error(busy))),
  );
  await using _screen = await mountWelcome();

  // The driver's install stream shows an install another Codex instance started.
  await act(async () => setInstall("codex", install({ operationId: "codex-work-install" })));
  expect(pageText()).not.toContain("Installing");
  await click("Set up Codex");
  await vi.waitFor(() => expect(pageText()).toContain(busy));
  expect(pageText()).not.toContain("Installing");
  button("Try again");
  await click("Cancel setup: Codex");
  await act(async () => {});
  expect(state.cancelProviderInstall).not.toHaveBeenCalled();
});

it("leaves the install step when Antigravity's install stream goes back to its managed runtime", async () => {
  setup([agent("antigravity", "Antigravity", notInstalled), agent("claudeAgent", "Claude Code")]);
  signInsStartWith({});
  await using _screen = await mountWelcome();

  await click("Set up Antigravity");
  await vi.waitFor(() => expect(state.startProviderInstall).toHaveBeenCalled());
  state.refreshProviders.mockClear();
  // The operation's own end never reaches the page: the stream shows the managed runtime again.
  await act(async () => setInstall("antigravity", install({ operationId: null, phase: "idle" })));
  await vi.waitFor(() => expect(state.refreshProviders).toHaveBeenCalled());
  expect(pageText()).not.toContain("Installing");
  expect(state.startProviderAuth).not.toHaveBeenCalled();
  await act(async () =>
    setProviders([
      agent("antigravity", "Antigravity", signedOut),
      agent("claudeAgent", "Claude Code"),
    ]),
  );
  // The sign-in step is current: it starts by itself.
  await vi.waitFor(() =>
    expect(state.startProviderAuth.mock.calls[0]?.[0].input.instanceId).toBe("antigravity"),
  );
});

it("keeps a sign-in handed to a terminal from starting again by itself", async () => {
  setup([agent("claudeAgent", "Claude Code", signedOut), agent("codex", "Codex", signedOut)]);
  // Welcome reopens while a sign-in it started earlier still runs.
  setAuth("claudeAgent", signIn("claudeAgent", claudeBrowser(true)));
  await using _screen = await mountWelcome();

  await click("Set up Claude Code");
  await vi.waitFor(() => expect(pageText()).toContain("Sign in at claude.ai"));
  await click("Other ways to sign in");
  await click("Use a terminal");
  expect(state.cancelProviderAuth).toHaveBeenCalledWith({
    environmentId: primaryId,
    input: { instanceId: "claudeAgent", flowId: "claudeAgent-flow" },
  });
  await act(async () => setAuth("claudeAgent", signIn("claudeAgent", { phase: "cancelled" })));
  await vi.waitFor(() => expect(pageText()).toContain("Sign-in stopped."));
  expect(state.startProviderAuth).not.toHaveBeenCalled();
  button("Start again");
  // Setting up Codex queues it behind it; Claude Code's sign-in still waits for a click.
  await setUpEach();
  expect(pageText()).toContain("Sign-in stopped.");
  expect(state.startProviderAuth).not.toHaveBeenCalled();
});

it("offers Set up again for a finished agent whose status changes, keeping the open one", async () => {
  setup([
    agent("claudeAgent", "Claude Code", signedOut),
    agent("codex", "Codex", signedOut),
    agent("antigravity", "Antigravity"),
  ]);
  signInsStartWith({ claudeAgent: claudeBrowser(true), codex: codexDeviceCode });
  await using _screen = await mountWelcome();

  await setUpEach();
  await vi.waitFor(() => expect(pageText()).toContain("Sign in at claude.ai"));
  await act(async () =>
    setProviders([
      agent("claudeAgent", "Claude Code"),
      agent("codex", "Codex", signedOut),
      agent("antigravity", "Antigravity"),
    ]),
  );
  await click("Next agent");
  await vi.waitFor(() => expect(pageText()).toContain("K7QF-2MXD"));
  await act(async () =>
    setProviders([
      agent("claudeAgent", "Claude Code", signedOut),
      agent("codex", "Codex", signedOut),
      agent("antigravity", "Antigravity"),
    ]),
  );
  expect(pageText()).toContain("K7QF-2MXD");
  button("Set up Claude Code");
});

it("does not restart a sign-in with another method once setup is cancelled", async () => {
  setup([agent("claudeAgent", "Claude Code", signedOut), agent("codex", "Codex")]);
  signInsStartWith({ claudeAgent: claudeBrowser(true) });
  await using _screen = await mountWelcome();

  await click("Set up Claude Code");
  await vi.waitFor(() => expect(pageText()).toContain("Sign in at claude.ai"));
  const stopped = Promise.withResolvers<unknown>();
  state.cancelProviderAuth.mockReturnValue(stopped.promise);
  await click("Other ways to sign in");
  await click("Anthropic Console");
  await click("Cancel setup: Claude Code");
  await act(async () => stopped.resolve(AsyncResult.success(undefined)));
  expect(state.startProviderAuth).toHaveBeenCalledOnce();
});

it("signs in through the terminal on a server that cannot sign in for the user", async () => {
  setup([
    agent("claudeAgent", "Claude Code", { ...signedOut, setup: undefined }),
    agent("codex", "Codex"),
  ]);
  await using _screen = await mountWelcome();

  await click("Set up Claude Code");
  await click("Open terminal");
  await vi.waitFor(() => expect(state.writeTerminal).toHaveBeenCalledOnce());
  expect(state.writeTerminal.mock.calls[0]![0].input.data).toBe("claude auth login");
  expect(state.startProviderAuth).not.toHaveBeenCalled();
});

it("keeps a signed-in ChatGPT account ready, and moves a signed-out one to the Codex CLI", async () => {
  const codexWork = ProviderInstanceId.make("codex-work");
  const managed = {
    [ProviderInstanceId.make("codex")]: {
      driver: ProviderDriverKind.make("codex"),
      config: { setupMode: "managed" },
    },
    [codexWork]: {
      driver: ProviderDriverKind.make("codex"),
      enabled: false,
      config: { setupMode: "managed" },
    },
  };
  setup(
    [agent("codex", "Codex", { auth: { status: "authenticated", label: "Pro plan" } })],
    managed,
  );
  {
    await using _screen = await mountWelcome();
    expect(pageText()).toContain("Pro plan");
    expect(pageText()).not.toMatch(NO_CHATGPT_CONNECTION);
  }

  setup(
    [
      agent("codex", "Codex", { ...signedOut, ...chatGptPaths }),
      agent("codex", "Codex Work", { ...signedOut, instanceId: codexWork }),
    ],
    managed,
  );
  await using _screen = await mountWelcome();
  await click("Set up Codex");
  await vi.waitFor(() => expect(state.mutateProviderInstance).toHaveBeenCalledOnce());
  const saved = () =>
    state.mutateProviderInstance.mock.lastCall![0].input.providerInstanceMutation.instance;
  expect(saved().config).toMatchObject({ setupMode: "existing" });

  // Turn on only enables a second account; it keeps its ChatGPT account mode.
  await click("Add more agents");
  await click("Turn on: Codex Work");
  await vi.waitFor(() => expect(state.mutateProviderInstance).toHaveBeenCalledTimes(2));
  expect(saved()).toMatchObject({ enabled: true, config: { setupMode: "managed" } });
});

it("follows the Codex CLI install after Set up moves a signed-out ChatGPT account to the CLI", async () => {
  type Instances = Record<string, { readonly config?: { readonly setupMode?: string } }>;
  type Config = { readonly settings: { readonly providerInstances: Instances } };
  type Mutation = { readonly instanceId: string; readonly instance: Instances[string] };
  const codex = agent("codex", "Codex", { ...notInstalled, ...chatGptPaths });
  setup([codex, agent("claudeAgent", "Claude Code")], {
    [ProviderInstanceId.make("codex")]: {
      driver: ProviderDriverKind.make("codex"),
      config: { setupMode: "managed" },
    },
  });
  const config = state.config as Atom.Writable<Config>;
  state.mutateProviderInstance.mockImplementation(
    async ({ input }: { input: { providerInstanceMutation: Mutation } }) => {
      const { instanceId, instance } = input.providerInstanceMutation;
      const current = appAtomRegistry.get(config);
      appAtomRegistry.set(config, {
        ...current,
        settings: {
          ...current.settings,
          providerInstances: { ...current.settings.providerInstances, [instanceId]: instance },
        },
      });
      return AsyncResult.success(undefined);
    },
  );
  // The server streams the installer of the mode the instance had when the page subscribed.
  const empty = () =>
    Atom.make(AsyncResult.success<ProviderInstallState | null>(null)).pipe(Atom.keepAlive);
  const managedStream = empty();
  const cliStream = empty();
  state.installs.set(
    "codex",
    Atom.make((get) =>
      get(
        appAtomRegistry.get(config).settings.providerInstances.codex?.config?.setupMode ===
          "managed"
          ? managedStream
          : cliStream,
      ),
    ).pipe(Atom.keepAlive),
  );
  state.startProviderInstall.mockImplementation(async () => {
    const started = install({ operationId: "codex-install" });
    appAtomRegistry.set(cliStream, AsyncResult.success(started));
    return AsyncResult.success(started);
  });
  await using _screen = await mountWelcome();

  await click("Set up Codex");
  await vi.waitFor(() => expect(state.startProviderInstall).toHaveBeenCalledOnce());
  state.refreshProviders.mockClear();
  await act(async () =>
    appAtomRegistry.set(
      cliStream,
      AsyncResult.success(install({ operationId: "codex-install", phase: "succeeded" })),
    ),
  );
  await vi.waitFor(() =>
    expect(state.refreshProviders).toHaveBeenCalledWith({
      environmentId: primaryId,
      input: { instanceId: "codex" },
    }),
  );
  expect(pageText()).not.toContain("Installing");
});

it("signs in to Grok Build in one step, with its plan said first and nothing to install", async () => {
  const bundled = { canInstall: false, canAuthenticate: true } as const;
  const off = { enabled: false, installed: false, status: "disabled" } as const;
  setup([agent("cursor", "Grok Build", { ...off, setup: bundled })], {});
  signInsStartWith({
    cursor: {
      interaction: {
        type: "browser",
        id: "browser",
        url: "https://cursor.com/loginDeepControl",
        requiresConsent: false,
      },
    },
  });
  await using _screen = await mountWelcome();

  expect(pageText()).toContain("Needs a Cursor account with a paid Grok Build plan.");
  await click("Sign in to Grok Build");
  await vi.waitFor(() =>
    expect(
      state.mutateProviderInstance.mock.calls[0]?.[0].input.providerInstanceMutation,
    ).toMatchObject({ instanceId: "cursor", instance: { enabled: true } }),
  );
  expect(pageText()).toContain("Step 1 of 1");
  expect(pageText()).not.toContain("Install Grok Build");
  await act(async () => {
    appAtomRegistry.update(state.config as Atom.Writable<{ settings: object }>, (config) => ({
      ...config,
      settings: {
        providerInstances: {
          cursor: { driver: ProviderDriverKind.make("cursor"), enabled: true },
        },
        projectSettingsOverrides: {},
      },
    }));
    setProviders([agent("cursor", "Grok Build", { ...signedOut, setup: bundled })]);
  });
  await vi.waitFor(() => expect(pageText()).toContain("Open cursor.com"));
  // Nothing opens until the user asks.
  expect(state.openExternal).not.toHaveBeenCalled();
});

it("says Antigravity is how to use Gemini, and replaces a CLI that is too old", async () => {
  setup([
    agent("antigravity", "Antigravity", {
      version: "1.3.4",
      status: "error",
      auth: { status: "unknown" },
      compatibilityAdvisory: {
        status: "broken",
        message: null,
        recommendedVersion: null,
        recommendedRange: null,
      },
    }),
  ]);
  await using _screen = await mountWelcome();

  expect(pageText()).toContain("Runs Gemini models. Needs a Google account");
  await click("Set up Antigravity");
  await vi.waitFor(() => expect(state.startProviderInstall).toHaveBeenCalled());
  expect(pageText()).toContain("Version 1.3.4 on this computer is too old");
});

it("offers the vendors not added yet, and never guides one as if it were Claude", async () => {
  setup([
    {
      ...agent("claudeAgent", "OpenRouter"),
      instanceId: ProviderInstanceId.make("openrouter"),
      vendor: "openrouter",
    },
    agent("codex", "Codex"),
  ]);
  await using _screen = await mountWelcome();
  await click("Add more agents");
  expect(document.querySelector('button[aria-label="Add OpenRouter"]')).toBeNull();
  expect(document.querySelector('button[aria-label="Add DeepSeek Harness (dsh)"]')).not.toBeNull();
  await click("Add DeepSeek");
  await vi.waitFor(() => expect(document.querySelector('input[type="password"]')).not.toBeNull());
  expect(pageText()).toContain("apart from your Claude account");
  expect(pageText()).not.toContain("Sign in with OpenRouter");
});

it("offers OpenCode models during first-run setup", async () => {
  setup([agent("codex", "Codex")]);
  await using _screen = await mountWelcome();
  await click("Add more agents");
  await click("Add OpenCode models");
  await vi.waitFor(() => expect(document.querySelector('input[type="password"]')).not.toBeNull());
  expect(pageText()).toContain("The OpenCode agent is a separate install.");
});

it.each([
  { result: "turns on", answer: AsyncResult.success({ approved: true }), opens: true },
  { result: "stays off", answer: AsyncResult.success({ approved: false }), opens: false },
  {
    result: "fails",
    answer: AsyncResult.failure(Cause.fail(new Error("The server is gone"))),
    opens: false,
  },
])(
  "when computer control $result, the permission card opens: $opens",
  async ({ answer, opens }) => {
    const order: Array<string> = [];
    state.computer = Atom.make(AsyncResult.success({ approved: false }));
    state.turnOnComputerControl.mockReset().mockImplementation(async () => {
      order.push("turn on");
      return answer;
    });
    using addToast = vi.spyOn(toastManager, "add");
    vi.stubGlobal("desktopBridge", {
      readMacPermissions: async () => ({
        permissions: [{ id: "accessibility", granted: false, optional: false }],
        needsRestart: false,
      }),
      readComputerSetup: async () => null,
      allowComputerControl: async () => void order.push("allow"),
      openMacPermissions: async (id: string) => void order.push(`card: ${id}`),
    });
    using _bridge = { [Symbol.dispose]: () => vi.unstubAllGlobals() };
    await using screen = await render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <MacPermissionsTile environmentId={primaryId} />
      </RegistryContext.Provider>,
    );
    await screen.getByRole("button", { name: /^Turn on computer control/ }).click();
    if (opens) {
      await vi.waitFor(() => expect(order).toEqual(["allow", "turn on", "card: accessibility"]));
      expect(addToast).not.toHaveBeenCalled();
      return;
    }
    await vi.waitFor(() =>
      expect(addToast).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Couldn’t turn on computer control" }),
      ),
    );
    expect(order).toEqual(["allow", "turn on"]);
  },
);

it("turns computer control on for later while the background service still runs", async () => {
  state.computer = Atom.make(AsyncResult.success({ approved: false }));
  state.turnOnComputerControl
    .mockReset()
    .mockResolvedValue(AsyncResult.success({ approved: false, availability: "no-desktop-app" }));
  state.updateServerSettings.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  using addToast = vi.spyOn(toastManager, "add");
  vi.stubGlobal("desktopBridge", {
    readMacPermissions: async () => ({
      permissions: [{ id: "accessibility", granted: false, optional: false }],
      needsRestart: false,
    }),
    readComputerSetup: async () => null,
    allowComputerControl: async () => {},
    getQuitSetting: async () => ({ supported: true, action: "keep", background: true }),
  });
  using _bridge = { [Symbol.dispose]: () => vi.unstubAllGlobals() };
  await using screen = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <MacPermissionsTile environmentId={primaryId} />
    </RegistryContext.Provider>,
  );
  await screen.getByRole("button", { name: /^Turn on computer control/ }).click();
  await vi.waitFor(() =>
    expect(addToast.mock.calls.map(([toast]) => toast.title)).toEqual([
      "Computer control starts once no agent or terminal is running",
    ]),
  );
  expect(state.updateServerSettings).toHaveBeenCalledWith({
    environmentId: primaryId,
    input: { patch: { enableComputerControl: true } },
  });
});

it("links to OpenCode where the server cannot install it", async () => {
  setup(
    [
      agent("codex", "Codex", notInstalled),
      agent("opencode", "OpenCode", { ...notInstalled, setup: CANNOT_INSTALL }),
    ],
    {
      opencode: { driver: "opencode", enabled: true },
    },
  );
  await using screen = await mountWelcome();
  expect(pageText()).toContain("or start free with OpenCode.");
  expect(pageText()).toContain("OpenCode is not installed yet. Get it, then press Check again.");
  expect(document.querySelector('a[href="https://opencode.ai"]')?.textContent).toBe("Get OpenCode");
  await expect.element(screen.getByRole("button", { name: "Check again" })).toBeVisible();
});

const openCodeOff = {
  ...notInstalled,
  enabled: false,
  status: "disabled",
  setup: { canInstall: true, canAuthenticate: false },
} as const;
const openCodeSettings = (enabled: boolean) => ({ opencode: { driver: "opencode", enabled } });

it("sets OpenCode up with one button: turns it on, installs it and says Ready", async () => {
  const codex = agent("codex", "Codex", notInstalled);
  setup([codex, agent("opencode", "OpenCode", openCodeOff)], openCodeSettings(false));
  state.mutateProviderInstance.mockImplementation(async () => {
    appAtomRegistry.update(state.config as Atom.Writable<object>, (config) => ({
      ...config,
      settings: { providerInstances: openCodeSettings(true), projectSettingsOverrides: {} },
    }));
    setProviders([
      codex,
      agent("opencode", "OpenCode", { ...openCodeOff, enabled: true, status: "error" }),
    ]);
    return AsyncResult.success(undefined);
  });
  await using _screen = await mountWelcome();
  expect(pageText()).not.toContain("Get OpenCode");
  expect(pageText()).toContain("Some free models may learn from what you send.");

  await click("Set up OpenCode");
  await vi.waitFor(() => expect(state.startProviderInstall).toHaveBeenCalledOnce());
  expect(pageText()).toContain("Step 1 of 1");
  expect(pageText()).toContain("Runs OpenCode's installer.");
  await click("Show command");
  expect(pageText()).toContain("curl -fsSL https://opencode.ai/install | bash");

  await act(async () =>
    setInstall(
      "opencode",
      install({ operationId: "opencode-install", phase: "failed", message: "No network." }),
    ),
  );
  await vi.waitFor(() => expect(pageText()).toContain("No network."));
  await click("Try again");
  await vi.waitFor(() => expect(state.startProviderInstall).toHaveBeenCalledTimes(2));

  await act(async () => {
    setInstall("opencode", install({ operationId: "opencode-install", phase: "succeeded" }));
    setProviders([
      codex,
      agent("opencode", "OpenCode", { auth: { status: "unknown" }, setup: openCodeOff.setup }),
    ]);
  });
  await vi.waitFor(() => expect(pageText()).toContain("Ready"));
  expect(pageText()).not.toContain("Step 1 of 1");
  expect(state.startProviderAuth).not.toHaveBeenCalled();
  expect(pageText()).toContain("Some free models may learn from what you send.");
});

it.each([
  { had: false, target: "new-chat" },
  { had: true, target: undefined },
])("leads from Continue to a new chat only for the first agent ($had)", async ({ had, target }) => {
  setup([agent("codex", "Codex", had ? {} : notInstalled)]);
  const onDone = vi.fn();
  const onCancel = vi.fn();
  await using screen = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <WelcomePage
        environmentId={primaryId}
        connectAgent
        startsChat
        onDone={onDone}
        onCancel={onCancel}
      />
    </RegistryContext.Provider>,
  );
  if (!had) {
    await expect.element(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
    await expect
      .element(screen.getByText("You can continue as soon as an agent is ready."))
      .toBeVisible();
    await act(async () => setProviders([agent("codex", "Codex")]));
  }
  await screen.getByRole("button", { name: "Continue" }).click();
  if (target === undefined) expect(onCancel).toHaveBeenCalledOnce();
  else await vi.waitFor(() => expect(onDone).toHaveBeenCalledExactlyOnceWith(target));
});

it("goes back from Continue when the agent was only still being checked on arrival", async () => {
  setup([
    agent("codex", "Codex", { installed: false, status: "warning", auth: { status: "unknown" } }),
  ]);
  const onDone = vi.fn();
  const onCancel = vi.fn();
  await using screen = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <WelcomePage
        environmentId={primaryId}
        connectAgent
        startsChat
        onDone={onDone}
        onCancel={onCancel}
      />
    </RegistryContext.Provider>,
  );
  await expect.element(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
  await act(async () => setProviders([agent("codex", "Codex")]));
  await screen.getByRole("button", { name: "Continue" }).click();
  expect(onCancel).toHaveBeenCalledOnce();
  expect(onDone).not.toHaveBeenCalled();
});

it("opens OpenCode's setup from Add more agents while another agent is ready", async () => {
  setup(
    [
      agent("codex", "Codex"),
      agent("opencode", "OpenCode", { ...openCodeOff, enabled: true, status: "error" }),
    ],
    openCodeSettings(true),
  );
  await using _screen = await mountWelcome();
  await click("Add more agents");
  await click("Set up OpenCode");
  await vi.waitFor(() => expect(state.startProviderInstall).toHaveBeenCalledOnce());
  expect(pageText()).toContain("Step 1 of 1");
});
