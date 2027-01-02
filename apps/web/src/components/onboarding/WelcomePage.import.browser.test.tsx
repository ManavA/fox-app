import { RegistryContext } from "@effect/atom-react";
import type { AgentSessionProjectCandidate } from "@t3tools/contracts/agentSessions";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthTerminalOperateScope,
  type AuthEnvironmentScope,
  type AuthSessionState,
} from "@t3tools/contracts/auth";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentCloudLinkStateResult } from "@t3tools/contracts/environmentHttp";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { readGhosttyLook } from "@t3tools/shared/terminalLook";
import { userEvent } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { act, render } from "../../../test/render";

type SessionResult = AsyncResult.AsyncResult<AuthSessionState, Error>;
type Project = {
  id: ProjectId;
  environmentId: EnvironmentId;
  workspaceRoot: string;
  title: string;
};
type CreateProjectInput = {
  environmentId: EnvironmentId;
  input: { projectId: ProjectId; workspaceRoot: string; title: string };
};
const state = vi.hoisted(() => ({
  sessions: new Map<string, unknown>(),
  projects: null as unknown,
  providers: null as unknown,
  config: null as unknown,
  candidates: null as unknown,
  createProject: vi.fn(),
  importThreads: vi.fn(),
  refreshProviders: vi.fn(),
  mutateProviderInstance: vi.fn(),
  completeOnboarding: vi.fn(),
  onDone: vi.fn(),
  scan: vi.fn(),
  refreshScan: vi.fn(),
  waitForProject: vi.fn(),
  cloud: false,
  auth: { isLoaded: true, isSignedIn: false, userId: null as string | null },
  linkState: null as unknown,
  linkError: null as string | null,
  refreshLinkState: vi.fn(),
  scanError: null as string | null,
  scanPending: false,
  runningTerminalIds: null as unknown,
  openTerminal: vi.fn(),
  writeTerminal: vi.fn(),
  closeTerminal: vi.fn(),
}));

vi.mock(import("@t3tools/client-runtime/state/session"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    createEnvironmentSessionAtoms: ((runtime: never) => ({
      ...actual.createEnvironmentSessionAtoms(runtime),
      sessionStateAtom: (id: EnvironmentId) => state.sessions.get(id),
    })) as never,
  };
});
vi.mock(import("../../cloud/publicConfig"), async (original) => ({
  ...(await original()),
  hasCloudPublicConfig: () => state.cloud,
}));
vi.mock(import("@clerk/react"), async (original) => ({
  ...(await original()),
  useAuth: (() => state.auth) as never,
}));
vi.mock(import("../clerk/clerkLoadFailure"), async (original) => ({
  ...(await original()),
  useClerkLoadFailed: () => false,
}));
vi.mock(import("../clerk/useT3ConnectAuthPrompt"), async (original) => ({
  ...(await original()),
  useT3ConnectAuthPrompt: (() => ({ openAuthPrompt: () => {} })) as never,
}));
vi.mock(import("../../cloud/cloudLinkState"), async (original) => {
  const { useAtomValue } = await import("@effect/atom-react");
  return {
    ...(await original()),
    useCloudLinkState: (() => ({
      data: useAtomValue(state.linkState as Atom.Atom<EnvironmentCloudLinkStateResult | null>),
      error: state.linkError,
      isPending: false,
      refresh: state.refreshLinkState,
    })) as never,
  };
});
vi.mock(import("../../onboarding/firstRun"), async (original) => ({
  ...(await original()),
  completeOnboarding: state.completeOnboarding,
}));
vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironmentIdentities: (() => [{ environmentId: "primary", label: "primary" }]) as never,
  usePrimaryEnvironmentId: (() => "primary") as never,
}));
vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    environmentProvidersIgnoringCheckedAtAtom: (() => state.providers) as never,
    serverEnvironment: {
      ...actual.serverEnvironment,
      providersValueAtom: (() => state.providers) as never,
      configValueAtom: (() => state.config) as never,
      refreshProviders: "refreshProviders" as never,
      mutateProviderInstance: "mutateProviderInstance" as never,
    },
  };
});
vi.mock(import("../../state/entities"), async (original) => {
  const { useAtomValue } = await import("@effect/atom-react");
  return {
    ...(await original()),
    useProjects: (() => useAtomValue(state.projects as Atom.Atom<Project[]>)) as never,
    readProjects: (() => appAtomRegistry.get(state.projects as Atom.Atom<Project[]>)) as never,
    waitForProject: ((ref: unknown) => state.waitForProject(ref)) as never,
  };
});
vi.mock(import("../../state/projects"), async (original) => ({
  ...(await original()),
  projectEnvironment: { create: "createProject" } as never,
}));
vi.mock(import("../../state/agentSessions"), async (original) => ({
  ...(await original()),
  agentSessionImport: "importThreads" as never,
}));
vi.mock(import("../../onboarding/useProjectScans"), async (original) => {
  const { useAtomValue } = await import("@effect/atom-react");
  return {
    ...(await original()),
    useProjectScans: (ids: readonly EnvironmentId[]) => {
      const candidates = useAtomValue(
        state.candidates as Atom.Atom<AgentSessionProjectCandidate[]>,
      );
      return ids.map((environmentId) => {
        state.scan({ environmentId });
        return {
          environmentId,
          data: (state.scanPending ? null : { candidates, truncated: false }) as never,
          isPending: state.scanPending,
          error: state.scanError,
          refresh: state.refreshScan,
        };
      });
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
vi.mock(import("../../state/terminalSessions"), async (original) => {
  const { useAtomValue } = await import("@effect/atom-react");
  return {
    ...(await original()),
    useThreadRunningTerminalIds: (() =>
      useAtomValue(state.runningTerminalIds as Atom.Atom<ReadonlyArray<string>>)) as never,
  };
});
vi.mock(import("../ThreadTerminalDrawer"), async (original) => ({
  ...(await original()),
  TerminalViewport: () => <div />,
}));
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((
    command:
      | "createProject"
      | "importThreads"
      | "refreshProviders"
      | "mutateProviderInstance"
      | "openTerminal"
      | "writeTerminal"
      | "closeTerminal",
  ) => state[command]) as never,
}));

import { __setClientSettingsForTests, getClientSettings } from "../../hooks/useSettings";
import { getThemeSnapshot, setAppearanceMode, setTheme } from "../../hooks/useTheme";
import { getCustomThemes, invalidateCustomThemes } from "../../themePalette";
import type { SetupStep } from "../../onboarding/setupSteps.logic";
import { setupStepKey, welcomeImportSelectionKey } from "../../onboarding/welcomeState";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { WelcomePage } from "./WelcomePage";

const primaryId = EnvironmentId.make("primary");
const readyClaude: ServerProvider = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  driver: ProviderDriverKind.make("claudeAgent"),
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-01-01T00:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
};

function session(scopes: ReadonlyArray<AuthEnvironmentScope>): AuthSessionState {
  return {
    authenticated: true,
    scopes: [AuthOrchestrationReadScope, ...scopes],
    auth: {
      policy: "remote-reachable",
      bootstrapMethods: ["one-time-token"],
      sessionMethods: ["bearer-access-token"],
      sessionCookieName: "t3_session",
    },
  };
}

function sessionAtom(environmentId: EnvironmentId) {
  return state.sessions.get(environmentId) as Atom.Writable<SessionResult>;
}

function projectsAtom() {
  return state.projects as Atom.Writable<ReadonlyArray<Project>>;
}

function candidatesAtom() {
  return state.candidates as Atom.Writable<ReadonlyArray<AgentSessionProjectCandidate>>;
}

function setGrant(environmentId: EnvironmentId, allowed: boolean) {
  appAtomRegistry.set(
    sessionAtom(environmentId),
    AsyncResult.success(session(allowed ? [AuthOrchestrationOperateScope] : [])),
  );
}

// Default selection only picks recently active projects, so pin "now".
const NOW = Date.parse("2026-01-01T00:00:00.000Z");

function candidate(
  path: string,
  overrides: Partial<AgentSessionProjectCandidate> = {},
): AgentSessionProjectCandidate {
  return {
    path,
    title: path.split("/").at(-1)!,
    sources: ["codex"],
    threadCount: 10,
    lastActiveAt: new Date(NOW - 60_000).toISOString(),
    alreadyImported: false,
    ...overrides,
  };
}

function recordProject({ environmentId, input }: CreateProjectInput) {
  appAtomRegistry.set(projectsAtom(), [
    ...appAtomRegistry.get(projectsAtom()),
    {
      id: input.projectId,
      environmentId,
      workspaceRoot: input.workspaceRoot,
      title: input.title,
    },
  ]);
  return AsyncResult.success(undefined);
}

// Resolves once the project reaches the mocked projects atom; the real helper's timeout is
// replaced per test with a rejection.
function waitForRecordedProject(ref: { environmentId: EnvironmentId; projectId: string }) {
  const find = () =>
    appAtomRegistry
      .get(projectsAtom())
      .find(
        (project) => project.id === ref.projectId && project.environmentId === ref.environmentId,
      );
  return new Promise<Project>((resolve) => {
    const current = find();
    if (current) return resolve(current);
    const unsubscribe = appAtomRegistry.subscribe(projectsAtom(), () => {
      const project = find();
      if (!project) return;
      unsubscribe();
      resolve(project);
    });
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

function pageText() {
  return document.body.textContent ?? "";
}

function button(label: string) {
  const found = [...document.querySelectorAll("button")].find(
    (element) => element.textContent?.trim() === label,
  );
  if (!found) throw new Error(`Missing button: ${label}`);
  return found;
}

async function click(label: string) {
  const target = button(label);
  expect(target.disabled).toBe(false);
  await act(async () => target.click());
}

// Agent history is read only when asked, so most cases ask for the list right away.
async function mountWelcome({
  choose = true,
  step = "work",
}: { choose?: boolean; step?: SetupStep } = {}) {
  localStorage.setItem(setupStepKey(primaryId), JSON.stringify(step));
  await using stack = new AsyncDisposableStack();
  const screen = stack.use(
    await render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <WelcomePage environmentId={primaryId} onDone={state.onDone} />
      </RegistryContext.Provider>,
    ),
  );
  if (choose && step === "work") await click("Choose projects");
  const owned = stack.move();
  return Object.assign(screen, { [Symbol.asyncDispose]: () => owned.disposeAsync() });
}

// The mocked modules read `state`, so every test starts by replacing all of it.
// Returns the clock spy so each test can `using` it; the spy would otherwise outlive the test.
function setup() {
  const now = vi.spyOn(Date, "now").mockReturnValue(NOW);
  state.sessions.clear();
  for (const id of [primaryId]) {
    state.sessions.set(
      id,
      Atom.make<SessionResult>(AsyncResult.success(session([AuthOrchestrationOperateScope]))).pipe(
        Atom.keepAlive,
      ),
    );
  }
  state.projects = Atom.make<ReadonlyArray<Project>>([]).pipe(Atom.keepAlive);
  state.providers = Atom.make<ReadonlyArray<ServerProvider>>([readyClaude]).pipe(Atom.keepAlive);
  state.config = Atom.make(null).pipe(Atom.keepAlive);
  state.candidates = Atom.make<ReadonlyArray<AgentSessionProjectCandidate>>([
    candidate("/projects/first"),
    candidate("/projects/second"),
  ]).pipe(Atom.keepAlive);
  state.createProject
    .mockReset()
    .mockImplementation(async (input: CreateProjectInput) => recordProject(input));
  state.importThreads
    .mockReset()
    .mockResolvedValue(AsyncResult.success({ importedCount: 1, skippedCount: 0 }));
  state.refreshProviders.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  state.mutateProviderInstance.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  state.completeOnboarding.mockReset().mockResolvedValue(undefined);
  state.onDone.mockReset();
  state.scan.mockReset();
  state.refreshScan.mockReset();
  state.waitForProject.mockReset().mockImplementation(waitForRecordedProject);
  state.cloud = false;
  state.auth = { isLoaded: true, isSignedIn: false, userId: null };
  state.linkState = Atom.make<EnvironmentCloudLinkStateResult | null>(null).pipe(Atom.keepAlive);
  state.linkError = null;
  state.refreshLinkState.mockReset();
  state.scanError = null;
  state.scanPending = false;
  state.runningTerminalIds = Atom.make<ReadonlyArray<string>>([]).pipe(Atom.keepAlive);
  for (const command of [state.openTerminal, state.writeTerminal, state.closeTerminal]) {
    command.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  }
  localStorage.removeItem(welcomeImportSelectionKey(primaryId));
  return now;
}

it("reads no agent history until asked, then imports it with one button and says what came over", async () => {
  using _now = setup();
  appAtomRegistry.set(candidatesAtom(), [
    candidate("/projects/first"),
    candidate("/projects/second"),
    candidate("/projects/third"),
    candidate("/projects/old", { lastActiveAt: "2025-06-01T00:00:00.000Z" }),
  ]);
  state.createProject.mockImplementation(async (input: CreateProjectInput) =>
    input.input.workspaceRoot === "/projects/third"
      ? AsyncResult.fail(new Error("The folder is gone"))
      : recordProject(input),
  );
  state.importThreads
    .mockResolvedValueOnce(AsyncResult.success({ importedCount: 4, skippedCount: 0 }))
    .mockResolvedValueOnce(AsyncResult.success({ importedCount: 2, skippedCount: 1 }));
  await using screen = await mountWelcome({ choose: false });
  expect(state.scan).not.toHaveBeenCalled();

  await click("Import projects and chats");
  await expect.element(screen.getByText("Imported 6 chats.")).toBeVisible();
  expect(state.mutateProviderInstance).not.toHaveBeenCalled();
  expect(state.createProject).toHaveBeenCalledTimes(3);
  await expect.element(screen.getByText("1 chat could not be imported.")).toBeVisible();
  await expect
    .element(screen.getByText("Could not import third. The folder is gone"))
    .toBeVisible();
  await expect
    .element(screen.getByText("1 other project was found and not imported."))
    .toBeVisible();
  expect(state.onDone).not.toHaveBeenCalled();

  // What is left can still come over, and only what failed is checked again.
  await click("Choose projects");
  await expect.element(screen.getByRole("checkbox", { name: /third/ })).toBeChecked();
  await expect.element(screen.getByRole("checkbox", { name: /old/ })).not.toBeChecked();
});

it("lets a person choose when nothing recent was found, and imports nothing by itself", async () => {
  using _now = setup();
  appAtomRegistry.set(candidatesAtom(), [
    candidate("/projects/old", { lastActiveAt: "2025-06-01T00:00:00.000Z" }),
  ]);
  await using screen = await mountWelcome({ choose: false });
  await click("Import projects and chats");
  await expect.element(screen.getByRole("checkbox", { name: /old/ })).not.toBeChecked();
  expect(state.createProject).not.toHaveBeenCalled();
});

it("says so when there is nothing to import, and still starts", async () => {
  using _now = setup();
  appAtomRegistry.set(candidatesAtom(), []);
  await using screen = await mountWelcome({ choose: false });
  await click("Import projects and chats");
  await expect.element(screen.getByText(/^No projects found/)).toBeVisible();
  await click("Start without a folder");
  await vi.waitFor(() => expect(state.onDone).toHaveBeenCalledExactlyOnceWith("without-folder"));
});

it("goes from the first screen to a chat in three screens", async () => {
  using _now = setup();
  await using screen = await mountWelcome({ step: "look" });
  expect(document.querySelectorAll("nav button")).toHaveLength(3);
  await click("Continue");
  await click("Continue");
  await click("Start without a folder");
  await vi.waitFor(() => expect(state.onDone).toHaveBeenCalledOnce());
  expect(state.scan).not.toHaveBeenCalled();
  await expect.element(screen.getByRole("main")).toBeInTheDocument();
});

it("opens a typed folder, and one that Fox knows with a single click", async () => {
  using _now = setup();
  appAtomRegistry.set(projectsAtom(), [
    {
      id: ProjectId.make("known"),
      environmentId: primaryId,
      workspaceRoot: "/projects/known",
      title: "known",
    },
  ]);
  await using screen = await mountWelcome({ choose: false });
  await screen.getByRole("textbox", { name: "Folder path" }).fill("/projects/new/");
  await click("Open new");
  expect(state.createProject).toHaveBeenCalledOnce();
  expect(state.createProject.mock.calls[0]![0].input).toMatchObject({
    workspaceRoot: "/projects/new",
    createWorkspaceRootIfMissing: false,
  });
  await vi.waitFor(() => expect(state.onDone).toHaveBeenCalledOnce());

  await screen.getByRole("list", { name: "Recent folders" }).getByRole("button").first().click();
  await vi.waitFor(() =>
    expect(state.onDone).toHaveBeenLastCalledWith({
      environmentId: primaryId,
      projectId: "known",
    }),
  );
  expect(state.createProject).toHaveBeenCalledOnce();
});

it("leaves setup at once with Skip setup", async () => {
  using _now = setup();
  await using _screen = await mountWelcome({ step: "look" });
  await click("Skip setup");
  await vi.waitFor(() => expect(state.onDone).toHaveBeenCalledOnce());
  expect(state.completeOnboarding).toHaveBeenCalledExactlyOnceWith({
    throughSetup: true,
    passedPermissions: false,
  });
});

it("completes accepted imports when permission is revoked after the final server write", async () => {
  using _now = setup();
  appAtomRegistry.set(candidatesAtom(), [candidate("/projects/first")]);
  const imported = deferred<{ importedCount: number; skippedCount: number }>();
  state.importThreads.mockImplementationOnce(async () =>
    AsyncResult.success(await imported.promise),
  );
  await using _screen = await mountWelcome();
  await click("Import 1 project");
  await act(async () => {
    setGrant(primaryId, false);
    imported.resolve({ importedCount: 1, skippedCount: 0 });
    await imported.promise;
  });
  expect(state.createProject).toHaveBeenCalledOnce();
  expect(state.importThreads).toHaveBeenCalledOnce();
  await vi.waitFor(() => expect(pageText()).toContain("Imported 1 chat."));
  expect(state.completeOnboarding).not.toHaveBeenCalled();

  await click("Start a new chat");
  expect(state.completeOnboarding).toHaveBeenCalledOnce();
  const created = state.createProject.mock.calls[0]?.[0] as CreateProjectInput;
  expect(state.onDone).toHaveBeenCalledExactlyOnceWith({
    environmentId: primaryId,
    projectId: created.input.projectId,
  });
});

it("leaves the Settings import with Back or Escape without importing or finishing setup", async () => {
  using _now = setup();
  const onCancel = vi.fn();
  await using _screen = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <WelcomePage
        environmentId={primaryId}
        onDone={state.onDone}
        onCancel={onCancel}
        reviewProjects
      />
    </RegistryContext.Provider>,
  );
  await vi.waitFor(() => button("Import 2 projects"));

  await click("Back");
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(onCancel).toHaveBeenCalledTimes(2);
  expect(state.createProject).not.toHaveBeenCalled();
  expect(state.completeOnboarding).not.toHaveBeenCalled();
  expect(state.onDone).not.toHaveBeenCalled();
});

it("goes on from the agents without one, and says that one can come later", async () => {
  using _now = setup();
  appAtomRegistry.set(state.providers as Atom.Writable<ReadonlyArray<ServerProvider>>, []);
  await using _screen = await mountWelcome({ step: "agents" });
  expect(pageText()).toContain(
    "No agent is ready yet. You can continue without one and connect it later.",
  );
  expect(pageText()).not.toContain("Skip this step");
  await click("Continue");
  // With no agent turned on there is no history to look through.
  expect(pageText()).not.toContain("Import projects and chats");
  expect(state.scan).not.toHaveBeenCalled();

  await click("Start without a folder");
  await vi.waitFor(() => expect(state.onDone).toHaveBeenCalledOnce());
  expect(state.createProject).not.toHaveBeenCalled();
});

it("checks an agent again once its install command finishes in the setup terminal", async () => {
  using _now = setup();
  appAtomRegistry.set(
    sessionAtom(primaryId),
    AsyncResult.success(session([AuthOrchestrationOperateScope, AuthTerminalOperateScope])),
  );
  appAtomRegistry.set(state.config as Atom.Writable<unknown>, {
    cwd: "/Users/dev",
    environment: { platform: { os: "darwin" }, capabilities: {} },
    keybindings: [],
    settings: { providerInstances: {}, projectSettingsOverrides: {} },
  });
  appAtomRegistry.set(state.providers as Atom.Writable<ReadonlyArray<ServerProvider>>, [
    { ...readyClaude, installed: false, status: "error", auth: { status: "unknown" } },
  ]);
  await using _screen = await mountWelcome({ step: "agents" });
  // An older server cannot install Claude Code itself, so its install step opens the terminal.
  await vi.waitFor(() => button("Set up"));
  await click("Set up");
  await click("Open terminal");
  await vi.waitFor(() => expect(state.writeTerminal).toHaveBeenCalledOnce());
  const { terminalId } = state.openTerminal.mock.calls[0]![0].input;
  const runningTerminalIds = state.runningTerminalIds as Atom.Writable<ReadonlyArray<string>>;
  const recheck = { environmentId: primaryId, input: { instanceId: readyClaude.instanceId } };

  await act(async () => appAtomRegistry.set(runningTerminalIds, [terminalId]));
  expect(state.refreshProviders).not.toHaveBeenCalledWith(recheck);
  // The shell stays open at its prompt after the install, so only the command exits.
  await act(async () => appAtomRegistry.set(runningTerminalIds, []));
  expect(state.refreshProviders).toHaveBeenCalledWith(recheck);
  expect(state.closeTerminal).not.toHaveBeenCalled();
});

it("passes vertical scrolling over the import list on to the Welcome page", async () => {
  using _now = setup();
  await using _screen = await mountWelcome();

  const list = document.querySelector("fieldset [data-slot=scroll-area-viewport]");
  if (!(list instanceof HTMLElement)) throw new Error("Missing import list");
  expect(getComputedStyle(list).overscrollBehaviorY).toBe("auto");
});

it("returns to the open step with its choices after a restart, until setup ends", async () => {
  using _now = setup();
  const imports = deferred<AsyncResult.AsyncResult<object, never>>();
  {
    await using _screen = await mountWelcome();
    state.importThreads.mockReturnValue(imports.promise);
    await click("Import 2 projects");
    expect(state.createProject).toHaveBeenCalledOnce();
  }

  state.importThreads.mockResolvedValue(AsyncResult.success({ importedCount: 1, skippedCount: 0 }));
  await using _screen = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <WelcomePage environmentId={primaryId} onDone={state.onDone} />
    </RegistryContext.Provider>,
  );
  // The project that already exists stays checked, so its history still comes over.
  await vi.waitFor(() => button("Import 1 project"));
  await click("Import 1 project");
  await vi.waitFor(() => expect(pageText()).toContain("Imported 2 chats."));
  expect(state.importThreads).toHaveBeenCalledTimes(3);
  await click("Start a new chat");
  expect(localStorage.getItem(setupStepKey(primaryId))).toBeNull();
  expect(localStorage.getItem(welcomeImportSelectionKey(primaryId))).toBeNull();
});

it("runs from the keyboard, and applies a look at once", async () => {
  using _now = setup();
  using _look = { [Symbol.dispose]: () => setAppearanceMode("system") };
  await using screen = await mountWelcome({ step: "look" });
  const title = (name: string) => expect.element(screen.getByRole("heading", { level: 1, name }));

  await title("Welcome to Fox").toBeVisible();
  await screen.getByRole("group", { name: "Light or dark" }).getByText("Light").click();
  // Inside a group the arrows choose; Enter still goes on.
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(screen.getByRole("radio", { name: "Dark" })).toBeChecked();
  expect(getThemeSnapshot().resolvedTheme).toBe("dark");
  await userEvent.keyboard("{Enter}");
  await title("Set up an agent").toBeVisible();
  await userEvent.keyboard("{ArrowLeft}");
  await title("Welcome to Fox").toBeVisible();
  // Escape leaves one step, never all of setup.
  await userEvent.keyboard("{Escape}");
  await title("Set up an agent").toBeVisible();
  await userEvent.keyboard("{Escape}");
  await title("Open a folder").toBeVisible();
  await userEvent.keyboard("{Escape}");
  await title("Open a folder").toBeVisible();
  expect(state.completeOnboarding).not.toHaveBeenCalled();
});

it("keeps a project unchecked after the others were imported", async () => {
  using _now = setup();
  await using screen = await mountWelcome();
  await vi.waitFor(() => button("Import 2 projects"));
  await screen.getByRole("checkbox", { name: /second/ }).click();
  await click("Import 1 project");
  await click("Choose projects");
  await expect.element(screen.getByRole("checkbox", { name: /second/ })).not.toBeChecked();
  expect(state.createProject).toHaveBeenCalledOnce();
});

it("offers this computer's Ghostty look, and Undo puts the theme and terminal settings back", async () => {
  using _now = setup();
  const settings = {
    ...DEFAULT_CLIENT_SETTINGS,
    fontFamilyTerminal: "Menlo",
    quickTerminalShortcut: {
      key: "y",
      metaKey: false,
      ctrlKey: true,
      shiftKey: false,
      altKey: true,
      modKey: false,
    },
  };
  __setClientSettingsForTests(settings);
  invalidateCustomThemes();
  setTheme("grove");
  setAppearanceMode("light");
  const look = await readGhosttyLook([
    {
      path: "config",
      text: "background = #1a1b26\nforeground = #c0caf5\nfont-family = JetBrains Mono\ncursor-style = bar",
    },
  ]);
  vi.stubGlobal("desktopBridge", {
    readGhosttyLook: async () => look,
    getClientSettings: async () => settings,
    setClientSettings: async () => {},
  });
  using _restore = {
    [Symbol.dispose]: () => {
      vi.unstubAllGlobals();
      __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
      setTheme("system");
      setAppearanceMode("system");
    },
  };
  await using screen = await mountWelcome({ step: "look" });

  await screen.getByRole("button", { name: "Use my Ghostty look" }).click();
  const undo = screen.getByRole("button", { name: "Undo" });
  await expect.element(undo).toBeEnabled();
  expect(getThemeSnapshot().resolvedTheme).toBe("dark");
  expect(getCustomThemes()).toHaveLength(1);
  expect(getClientSettings()).toMatchObject({
    fontFamilyTerminal: "JetBrains Mono",
    terminalCursorStyle: "bar",
  });

  // Undo is still there after a look at another step.
  await click("Continue");
  await act(async () => {
    document.querySelector<HTMLButtonElement>("[aria-label^='Look, step']")!.click();
  });
  await undo.click();
  await expect.element(screen.getByRole("button", { name: "Use my Ghostty look" })).toBeEnabled();
  expect(getThemeSnapshot()).toMatchObject({
    theme: "grove",
    appearanceMode: "light",
    themeHalves: null,
  });
  expect(getCustomThemes()).toEqual([]);
  expect(getClientSettings()).toEqual(settings);
});
