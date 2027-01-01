import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { DEFAULT_RESOLVED_KEYBINDINGS } from "@t3tools/shared/keybindings";
import { DEFAULT_CLIENT_SETTINGS, DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type * as Atom from "effect/reactivity/Atom";
import { act, render, stubGlobal } from "../../test/render";
import { AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import { registerTerminalFocusTarget } from "../lib/terminalFocus";
import { registerTerminalActions } from "./terminal/terminalActions";
import { CommandPalette } from "./CommandPaletteHost";
import { toastManager } from "./ui/toast";
import { openCommandPalette } from "../commandPaletteBus";
import { DraftId } from "../composerDraftStore";
import { environmentServerConfigsAtom, primaryServerKeybindingsAtom } from "../state/server";
import { filesystemEnvironment } from "../state/filesystem";
import { projectEnvironment } from "../state/projects";
import { sourceControlEnvironment } from "../state/sourceControl";

const createdProject = {
  _tag: "Success",
  value: { projectId: "project-created", workspaceRoot: "/workspace/new-project" },
} as const;

const scopes = vi.hoisted(() => ({
  denied: undefined as string | undefined,
  sourceControl: undefined as unknown,
  isBrowsePending: false,
  lookupRepository: vi.fn(),
  hasRemote: false,
  projects: [] as EnvironmentProject[],
  remoteProviders: [] as ServerProvider[],
  browse: vi.fn().mockResolvedValue({ _tag: "Success", value: { entries: [] } }),
  moveWorkspace: vi.fn().mockResolvedValue({ _tag: "Success" }),
  createNewProject: vi.fn<() => Promise<typeof createdProject>>(),
  openDraft: vi.fn<(projectRef?: ReturnType<typeof scopeProjectRef>) => Promise<void>>(),
  addProject:
    vi.fn<
      (command?: {
        readonly environmentId: EnvironmentId;
        readonly input: { readonly projectId: ProjectId; readonly workspaceRoot: string };
      }) => Promise<{ _tag: "Success"; value: Partial<EnvironmentProject> }>
    >(),
  waitForProject: vi.fn<() => Promise<EnvironmentProject | undefined>>(),
}));
const setup = (deniedScope?: string, sourceControl?: unknown, isBrowsePending = false) => {
  scopes.denied = deniedScope;
  scopes.sourceControl = sourceControl;
  scopes.hasRemote = false;
  scopes.projects = [];
  scopes.remoteProviders = [];
  scopes.browse.mockClear();
  scopes.moveWorkspace.mockClear();
  scopes.createNewProject.mockReset().mockResolvedValue(createdProject);
  scopes.openDraft.mockReset().mockResolvedValue(undefined);
  scopes.addProject.mockReset().mockResolvedValue({
    _tag: "Success",
    value: { id: ProjectId.make("project-cloned") },
  });
  scopes.isBrowsePending = isBrowsePending;
  scopes.waitForProject.mockReset().mockResolvedValue(undefined);
};

const paletteEnvironments = () => [
  {
    environmentId: "local",
    label: "Local",
    connection: { phase: "connected" },
    entry: { target: { _tag: "PrimaryConnectionTarget" } },
    serverConfig: {
      environment: { platform: { os: "linux" }, capabilities: { projectCloneTracking: true } },
      settings: { ...DEFAULT_SERVER_SETTINGS, addProjectBaseDirectory: "/workspace/" },
      newProjectsRoot: "/workspace/",
      providers: [],
    },
  },
  ...(scopes.hasRemote
    ? [
        {
          environmentId: "remote",
          label: "Build machine",
          connection: { phase: "connected" },
          entry: { target: { _tag: "BearerConnectionTarget", connectionId: "saved:remote" } },
          serverConfig: {
            environment: { platform: { os: "linux" }, capabilities: {} },
            settings: { ...DEFAULT_SERVER_SETTINGS, addProjectBaseDirectory: "/remote/" },
            providers: scopes.remoteProviders,
          },
        },
      ]
    : []),
];

vi.mock("@effect/atom-react", async (original) => {
  const actual = await original<typeof import("@effect/atom-react")>();
  return {
    ...actual,
    useAtomValue: (atom: Atom.Atom<unknown>, select?: (value: unknown) => unknown) => {
      if (atom === environmentServerConfigsAtom) {
        const configs = new Map(
          paletteEnvironments().map(({ environmentId, serverConfig }) => [
            environmentId,
            serverConfig,
          ]),
        );
        return select ? select(configs) : configs;
      }
      if (atom === primaryServerKeybindingsAtom) return DEFAULT_RESOLVED_KEYBINDINGS;
      return select ? actual.useAtomValue(atom, select) : actual.useAtomValue(atom);
    },
  };
});
vi.mock("./ProjectFavicon", async (original) => ({
  ...(await original<typeof import("./ProjectFavicon")>()),
  ProjectFavicon: () => null,
}));
vi.mock("../hooks/useTheme", () => ({
  endThemePreview: () => false,
  previewTheme: () => undefined,
  useRenderedAppearance: () => "light",
  useTheme: () => ({ theme: "t3-chat", resolvedTheme: "light", appearanceMode: "light" }),
}));
vi.mock("../hooks/useCustomThemes", () => ({ useCustomThemes: () => [] }));
vi.mock("../hooks/useEnvironmentTheme", () => ({ useEnvironmentThemeDefinitions: () => [] }));
vi.mock("../hooks/useSettings", async (original) => ({
  ...(await original<typeof import("../hooks/useSettings")>()),
  useClientSettings: () => DEFAULT_CLIENT_SETTINGS,
  useUpdateEnvironmentSettings: () => () => undefined,
}));
vi.mock("../hooks/useScratchProject", () => ({
  useScratchProject: () => ({
    scratchEnvironmentId: () => null,
    scratchWorkspaceRootFor: () => null,
  }),
}));
vi.mock("../hooks/useHandleNewThread", () => ({
  useHandleNewThread: () => ({
    activeDraftThread: null,
    activeThread: null,
    defaultProjectRef: null,
    handleNewThread: scopes.openDraft,
  }),
  useNewThreadHandler: () => async () => undefined,
}));
vi.mock("../hooks/useOpenPanelPullRequestUrl", () => ({ useOpenPanelPullRequestUrl: () => null }));
vi.mock("../connection/useDesktopLocalBootstraps", () => ({ useDesktopLocalBootstraps: () => [] }));
vi.mock("../state/use-atom-command", () => ({
  // The add-project destination step starts a clone and follows its project id.
  useAtomCommand: (command: unknown) =>
    command === projectEnvironment.createNew
      ? scopes.createNewProject
      : command === projectEnvironment.create
        ? scopes.addProject
        : command === projectEnvironment.moveThreadWorkspace
          ? scopes.moveWorkspace
          : async () => ({ _tag: "Success", value: { projectId: "project-cloned" } }),
}));
vi.mock("../state/use-atom-query-runner", () => ({
  // Doubles as the add-project folder scan, which finds nothing to track.
  useAtomQueryRunner: (family: unknown) =>
    family === sourceControlEnvironment.repository ? scopes.lookupRepository : scopes.browse,
}));
vi.mock("../state/environments", async (original) => ({
  ...(await original<typeof import("../state/environments")>()),
  useEnvironments: () => ({
    environments: paletteEnvironments(),
  }),
  usePrimaryEnvironmentId: () => "local",
  useEnvironmentProviders: () =>
    new Map([
      ["local", []],
      ["remote", scopes.remoteProviders],
    ]),
}));
vi.mock("../state/entities", async (original) => ({
  ...(await original<typeof import("../state/entities")>()),
  useProjects: () => scopes.projects,
  usePaletteThreadShells: () => [],
  readVisibleThreadShells: () => [],
  useHiddenThreadKeys: () => new Set(),
  useAnyEnvironmentHiding: () => false,
  useEnvironmentThreadRefs: () => [],
  useServerConfigs: () => new Map(),
  useProjectOrganizationEnvironmentIds: () => new Set(),
  waitForProject: scopes.waitForProject,
}));
vi.mock("../state/queries", async (original) => ({
  ...(await original<typeof import("../state/queries")>()),
  useThreadSearch: (_environmentIds: unknown, query: string) => ({
    matches: [],
    query,
    isPending: false,
    isSettled: true,
    failed: false,
    failedEnvironmentIds: [],
  }),
}));
vi.mock("../state/session", async (original) => ({
  ...(await original<typeof import("../state/session")>()),
  useEnvironmentScope: (_environmentId: unknown, scope: string) => scope !== scopes.denied,
  readEnvironmentScope: () => true,
}));
vi.mock("../state/filesystem", async (original) => ({
  ...(await original<typeof import("../state/filesystem")>()),
  useFilesystemReadAccess: () => ({ canReadFiles: true, isPending: false, error: null }),
}));
vi.mock("../state/query", async (original) => ({
  ...(await original<typeof import("../state/query")>()),
  useEnvironmentQuery: (atom: unknown) => {
    const remoteBrowse = (partialPath: string) =>
      filesystemEnvironment.browse({
        environmentId: EnvironmentId.make("remote"),
        input: { partialPath },
      });
    const data =
      scopes.hasRemote && atom === remoteBrowse("/remote/")
        ? { parentPath: "/remote", entries: [{ name: "app", fullPath: "/remote/app" }] }
        : scopes.hasRemote && atom === remoteBrowse("/remote/app/")
          ? { parentPath: "/remote/app", entries: [] }
          : atom === null
            ? null
            : scopes.sourceControl;
    return { data, isLoading: false, isPending: scopes.isBrowsePending };
  },
}));
vi.mock("./settings/useAvailableSettingsSearchItems", () => ({
  useAvailableSettingsSearchItems: () => [],
}));

async function submitProjectAdd(source: string, input: string, draftId?: DraftId) {
  await act(() => openCommandPalette({ open: "add-project", ...(draftId && { draftId }) }));
  await page.getByText(source, { exact: true }).click();
  await page.getByRole("combobox").fill(input);
  await userEvent.keyboard("{Enter}");
}

const environmentId = EnvironmentId.make("local");

it("adds a typed folder directly from the first project step", async () => {
  setup();
  await using _screen = await render(<CommandPalette>{null}</CommandPalette>);
  await act(() => openCommandPalette({ open: "add-project" }));
  await page.getByRole("combobox").fill("/workspace/typed");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(scopes.addProject).toHaveBeenCalledWith(
      expect.objectContaining({
        input: expect.objectContaining({ workspaceRoot: "/workspace/typed" }),
      }),
    ),
  );
});

it("accepts a Git address directly from the first project step", async () => {
  setup();
  await using _screen = await render(<CommandPalette>{null}</CommandPalette>);
  await act(() => openCommandPalette({ open: "add-project" }));
  await page.getByRole("combobox").fill("https://example.com/acme/demo.git");
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByRole("combobox")).toHaveValue("/workspace/demo");
});

it("rejects a picked POSIX folder whose name ends in a space instead of adding its sibling", async () => {
  setup();
  scopes.projects = [
    {
      id: ProjectId.make("demo"),
      environmentId,
      title: "demo",
      workspaceRoot: "/workspace/demo",
      defaultModelSelection: null,
      scripts: [],
      createdAt: "2026-12-13T00:00:00.000Z",
      updatedAt: "2026-12-13T00:00:00.000Z",
    },
  ];
  using _bridge = stubGlobal("desktopBridge", {
    getWslState: async () => null,
    pickFolder: async () => "/workspace/demo ",
  });
  await using _screen = await render(<CommandPalette>{null}</CommandPalette>);
  using toast = vi.spyOn(toastManager, "add");
  await act(() => openCommandPalette({ open: "add-project" }));
  await page.getByText("Local folder", { exact: true }).click();
  await act(() =>
    (page.getByRole("button", { name: /Open in/ }).element() as HTMLButtonElement).click(),
  );

  await vi.waitFor(() =>
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "error",
        description:
          "This folder's name ends in whitespace, which project paths cannot keep. Rename the folder, then choose it again.",
      }),
    ),
  );
  expect(scopes.addProject).not.toHaveBeenCalled();
  expect(scopes.openDraft).not.toHaveBeenCalled();
});

it("names the folder that Add takes", async () => {
  setup();
  await using _screen = await render(<CommandPalette>{null}</CommandPalette>);
  await act(() => openCommandPalette({ open: "add-project" }));
  await page.getByText("Local folder", { exact: true }).click();
  await page.getByRole("combobox").fill("/workspace/missing");
  await expect.element(page.getByText("/workspace/missing", { exact: true })).toBeVisible();
  await act(() =>
    (
      page
        .getByRole("button", { name: /Make this new folder and add it/ })
        .element() as HTMLButtonElement
    ).click(),
  );
  await vi.waitFor(() =>
    expect(scopes.addProject).toHaveBeenCalledWith(
      expect.objectContaining({
        input: expect.objectContaining({ workspaceRoot: "/workspace/missing" }),
      }),
    ),
  );
});

it("opens the folder a half-typed name begins, and makes a new one only from its own row", async () => {
  setup();
  scopes.sourceControl = {
    parentPath: "/workspace",
    entries: [{ name: "notes", fullPath: "/workspace/notes" }],
  } as never;
  await using _screen = await render(<CommandPalette>{null}</CommandPalette>);
  await act(() => openCommandPalette({ open: "add-project" }));
  await page.getByText("Local folder", { exact: true }).click();
  await page.getByRole("combobox").fill("/workspace/not");
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByRole("combobox")).toHaveValue("/workspace/notes/");
  expect(scopes.addProject).not.toHaveBeenCalled();
});

it.each([
  {
    submits: ["next", "right"],
    replies: [
      ["next", 0],
      ["right", 1],
    ],
    opens: "right",
  },
] as const)("opens only the newest folder when replies arrive %j", async (row) => {
  setup();
  const pending = new Map<string, PromiseWithResolvers<void>>();
  scopes.addProject.mockImplementation(async (command) => {
    if (!command) throw new Error("Missing create command");
    const reply = Promise.withResolvers<void>();
    pending.set(command.input.workspaceRoot, reply);
    await reply.promise;
    return { _tag: "Success", value: { id: command.input.projectId } };
  });
  await using _screen = await render(<CommandPalette>{null}</CommandPalette>);
  const [first, ...rest] = row.submits;
  await submitProjectAdd("Local folder", `/workspace/${first}`);
  for (const name of rest) {
    await page.getByRole("combobox").fill(`/workspace/${name}`);
    await userEvent.keyboard("{Enter}");
  }
  for (const [name, opens] of row.replies) {
    await act(async () => {
      const reply = pending.get(`/workspace/${name}`);
      reply?.resolve();
      await reply?.promise;
    });
    expect(scopes.openDraft).toHaveBeenCalledTimes(opens);
  }
  const creates = scopes.addProject.mock.calls.map(([command]) => command);
  expect(creates.map((command) => [command?.environmentId, command?.input.workspaceRoot])).toEqual([
    [environmentId, "/workspace/next"],
    [environmentId, "/workspace/right"],
  ]);
  const opened = creates.find(
    (command) => command?.input.workspaceRoot === `/workspace/${row.opens}`,
  );
  expect(scopes.openDraft).toHaveBeenLastCalledWith(
    expect.objectContaining({ environmentId, projectId: opened?.input.projectId }),
  );
});

it("starts a grouped project's thread on the checkout whose machine has a usable provider", async () => {
  setup();
  scopes.hasRemote = true;
  scopes.remoteProviders = [
    {
      instanceId: ProviderInstanceId.make("codex"),
      driver: ProviderDriverKind.make("codex"),
      enabled: true,
      installed: true,
      version: "1.0.0",
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-12-13T00:00:00.000Z",
      models: [],
      slashCommands: [],
      skills: [],
    },
  ];
  const checkout = {
    id: ProjectId.make("demo-local"),
    environmentId,
    title: "demo",
    workspaceRoot: "/workspace/demo",
    repositoryIdentity: {
      canonicalKey: "github.com/example/demo",
      locator: {
        source: "git-remote",
        remoteName: "origin",
        remoteUrl: "https://github.com/example/demo.git",
      },
    },
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-12-13T00:00:00.000Z",
    updatedAt: "2026-12-13T00:00:00.000Z",
  } satisfies EnvironmentProject;
  const usable = {
    ...checkout,
    id: ProjectId.make("demo-remote"),
    environmentId: EnvironmentId.make("remote"),
    workspaceRoot: "/remote/demo",
  };
  scopes.projects = [checkout, usable];
  await using _screen = await render(<CommandPalette>{null}</CommandPalette>);
  await act(() => openCommandPalette({ open: "new-thread-in" }));
  await page.getByRole("option", { name: /demo/ }).click();

  await vi.waitFor(() => expect(scopes.openDraft).toHaveBeenCalledOnce());
  expect(scopes.openDraft).toHaveBeenCalledWith(scopeProjectRef(usable.environmentId, usable.id));
});

/** Two shells of a draft that is not a thread yet. */
async function renderShells(machine: string) {
  const threadRef = scopeThreadRef(EnvironmentId.make(machine), ThreadId.make("draft-thread"));
  const shell = (id: string) => (
    <textarea
      aria-label={id}
      ref={(element) =>
        element
          ? registerTerminalFocusTarget({
              threadRef,
              terminalId: id,
              element,
              focus: () => (element.focus(), true),
            })
          : undefined
      }
    />
  );
  const shells = (ids: readonly string[]) => (
    <CommandPalette>
      <div data-terminal-owner="right-panel">
        {ids.map((id) => (
          <div key={id}>{shell(id)}</div>
        ))}
      </div>
    </CommandPalette>
  );
  await using stack = new AsyncDisposableStack();
  const screen = stack.use(await render(shells(["one", "two"])));
  let open: readonly string[] = ["one", "two"];
  const run = vi.fn((_command: string, _owner: string | null, id?: string) =>
    open.includes(id ?? ""),
  );
  stack.defer(registerTerminalActions(scopedThreadKey(threadRef), run));
  await screen.getByRole("textbox", { name: "two" }).click();
  await act(() => openCommandPalette());
  await page.getByRole("combobox").fill("split right");
  const owned = stack.move();
  return {
    run,
    show: (ids: readonly string[]) => {
      open = ids;
      return screen.rerender(shells(ids));
    },
    shell: (id: string) => screen.getByRole("textbox", { name: id }).element(),
    [Symbol.asyncDispose]: () => owned.disposeAsync(),
  };
}

it.each(["local", "remote"])("splits the focused shell of a draft on a %s computer", async (on) => {
  setup();
  scopes.hasRemote = true;
  await using shells = await renderShells(on);
  await expect.element(page.getByRole("option", { name: /Split right/ }).first()).toBeVisible();
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(shells.run.mock.calls).toEqual([["terminal.split", "right-panel", "two"]]),
  );
});

it("says so when the shell is gone and never uses another one", async () => {
  setup();
  await using shells = await renderShells("local");
  using toast = vi.spyOn(toastManager, "add");
  await expect.element(page.getByRole("option", { name: /Split right/ }).first()).toBeVisible();
  await shells.show(["one"]);
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(toast).toHaveBeenCalledOnce());
  expect(shells.run.mock.calls).toEqual([["terminal.split", "right-panel", "two"]]);
});

it("offers a viewer no shell action and gives the focus back on Escape", async () => {
  setup(AuthTerminalOperateScope);
  await using shells = await renderShells("local");
  await expect
    .element(page.getByRole("option", { name: /Split right/ }).first())
    .not.toBeInTheDocument();
  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(document.activeElement).toBe(shells.shell("two")));
});
