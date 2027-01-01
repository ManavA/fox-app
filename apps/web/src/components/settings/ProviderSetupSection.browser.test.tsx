import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderAuthState, ProviderInstallState } from "@t3tools/contracts/providerSetup";
import type { ServerProvider } from "@t3tools/contracts/server";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { act, render } from "../../../test/render";
import { previewThemePalette } from "../../themePalette";

const setup = vi.hoisted(() => ({
  auth: null as ProviderAuthState | null,
  installation: null as ProviderInstallState | null,
  authState: vi.fn(() => "auth"),
  installState: vi.fn(() => "installation"),
  startAuth: vi.fn(),
  completeAuth: vi.fn(),
  respondAuth: vi.fn(),
  cancelAuth: vi.fn(),
  logoutAuth: vi.fn(),
  startInstall: vi.fn(),
  cancelInstall: vi.fn(),
  removeInstall: vi.fn(),
  confirm: vi.fn(),
  broadcasting: false,
}));

vi.mock(import("../../hooks/useBroadcastMode"), async (original) => {
  const { useSyncExternalStore } = await import("react");
  const subscribe = (listener: () => void) => {
    queryListeners.add(listener);
    return () => queryListeners.delete(listener);
  };
  return {
    ...(await original()),
    useBroadcastModeEnabled: () => useSyncExternalStore(subscribe, () => setup.broadcasting),
  };
});

vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      providerAuthState: setup.authState as never,
      providerInstallState: setup.installState as never,
      startProviderAuth: setup.startAuth as never,
      completeProviderAuth: setup.completeAuth as never,
      respondProviderAuth: setup.respondAuth as never,
      cancelProviderAuth: setup.cancelAuth as never,
      logoutProviderAuth: setup.logoutAuth as never,
      startProviderInstall: setup.startInstall as never,
      cancelProviderInstall: setup.cancelInstall as never,
      removeProviderInstallation: setup.removeInstall as never,
    },
  };
});
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: unknown) => command) as never,
}));
const queryListeners = vi.hoisted(() => new Set<() => void>());
vi.mock(import("../../state/query"), async (original) => {
  const { useSyncExternalStore } = await import("react");
  const subscribe = (listener: () => void) => {
    queryListeners.add(listener);
    return () => queryListeners.delete(listener);
  };
  return {
    ...(await original()),
    useEnvironmentQuery: ((atom: string) => ({
      data: useSyncExternalStore(subscribe, () =>
        atom === "auth" ? setup.auth : setup.installation,
      ),
      error: null,
      isPending: false,
      refresh: vi.fn(),
    })) as never,
  };
});
const publish = () =>
  act(async () => {
    for (const listener of queryListeners) listener();
  });
vi.mock(import("../../localApi"), async (original) => ({
  ...(await original()),
  ensureLocalApi: () => ({ dialogs: { confirm: setup.confirm } }) as never,
}));

import { ProviderSetupSection } from "./ProviderSetupSection";

const environmentId = EnvironmentId.make("remote-google");
const instanceId = ProviderInstanceId.make("antigravity_work");
const provider: ServerProvider = {
  instanceId,
  driver: ProviderDriverKind.make("antigravity"),
  installed: true,
  enabled: true,
  version: "test-version",
  status: "error",
  auth: { status: "unauthenticated" },
  checkedAt: "2026-09-02T00:00:00.000Z",
  models: [],
  skills: [],
  slashCommands: [],
  setup: { canAuthenticate: true, canInstall: true },
};

function authState(patch: Partial<ProviderAuthState> = {}): ProviderAuthState {
  return {
    instanceId,
    phase: "waiting",
    flowId: "flow-1",
    authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth?state=test-only",
    expiresAt: "2026-09-02T00:05:00.000Z",
    message: null,
    ...patch,
  };
}

interface SectionOptions {
  readOnly?: boolean;
  provider?: ServerProvider;
  enabled?: boolean;
  binaryPath?: string;
}

function section(options: SectionOptions = {}) {
  return (
    <div className="min-h-screen bg-background">
      <ProviderSetupSection
        environmentId={environmentId}
        environmentLabel="Remote Google device"
        instanceId={instanceId}
        provider={options.provider ?? provider}
        binaryPath={options.binaryPath}
        enabled={options.enabled ?? true}
        readOnly={options.readOnly ?? false}
        displayName="Antigravity"
        managedRuntime
      />
    </div>
  );
}

async function renderSetup(options: SectionOptions = {}) {
  const screen = await render(section(options));
  const { container } = screen;
  const button = (label: string) =>
    [...container.querySelectorAll("button")].find(
      (element) => element.textContent === label || element.getAttribute("aria-label") === label,
    ) ?? null;
  return Object.assign(screen, {
    button,
    async click(label: string) {
      const target = button(label);
      expect(target, `button ${label}`).not.toBeNull();
      expect(target!.disabled, `${label} disabled`).toBe(false);
      await act(async () => target!.click());
    },
    occurrences: (text: string) => (container.textContent ?? "").split(text).length - 1,
    callbackInput: () =>
      container.querySelector<HTMLInputElement>(`[id="provider-callback-${instanceId}"]`)!,
  });
}

function resetSetup() {
  vi.clearAllMocks();
  setup.broadcasting = false;
  setup.auth = authState();
  setup.installation = {
    driver: ProviderDriverKind.make("antigravity"),
    operationId: null,
    phase: "idle",
    downloadedBytes: 0,
    totalBytes: null,
    version: null,
    installedVersion: null,
    canRemove: false,
    message: null,
  };
  for (const command of [
    setup.startAuth,
    setup.completeAuth,
    setup.cancelAuth,
    setup.logoutAuth,
    setup.startInstall,
    setup.cancelInstall,
    setup.removeInstall,
  ]) {
    command.mockReset().mockResolvedValue({ _tag: "Success", value: undefined });
  }
  setup.confirm.mockReset().mockResolvedValue(false);
}

describe("Antigravity setup", () => {
  it("shows the program and version even when installation is complete", async () => {
    resetSetup();
    await using screen = await renderSetup();
    expect(screen.container.textContent).toContain("Program in use");
    expect(screen.container.textContent).toContain("test-version");
  });

  it("explains setup on an older host", async () => {
    resetSetup();
    setup.auth = null;
    const { setup: _setup, ...olderProvider } = provider;
    await using screen = await renderSetup({ provider: olderProvider });
    expect(screen.occurrences("Update this computer to manage Antigravity.")).toBe(1);
  });

  it("keeps external installation and sign-in visible", async () => {
    resetSetup();
    setup.auth = null;
    await using screen = await renderSetup({
      provider: {
        ...provider,
        installed: false,
        version: null,
        setup: { canAuthenticate: false, canInstall: false },
      },
    });
    expect(screen.button("Install Antigravity")?.disabled).toBe(true);
    expect(screen.button("Sign in")?.disabled).toBe(true);
    expect(
      screen.occurrences(
        "Fox can't install it here. Install it yourself or set its command below.",
      ),
    ).toBe(1);

    const pictures = import.meta.env.VITE_AGENT_SETUP_PICTURES;
    if (pictures) {
      try {
        for (const [theme, width] of [
          ["light", 900],
          ["dark", 900],
          ["light", 390],
          ["dark", 390],
        ] as const) {
          previewThemePalette("fox-default", theme);
          await page.viewport(width, 460);
          await page.screenshot({
            path: `${pictures}/${theme}-${width}.png`,
            scale: "css",
          } as never);
        }
      } finally {
        previewThemePalette("fox-default", "light");
      }
    }
  });

  it("waits for verified auth after submitting a callback to the selected environment", async () => {
    resetSetup();
    const callbackUrl = "http://127.0.0.1:5555/?state=test-only&code=test-only";
    await using screen = await renderSetup();
    await userEvent.fill(screen.callbackInput(), callbackUrl);
    await screen.click("Continue");

    expect(setup.completeAuth).toHaveBeenCalledWith({
      environmentId,
      input: { instanceId, flowId: "flow-1", callbackUrl },
    });
    expect(screen.occurrences("Signed in")).toBe(0);
    expect(screen.callbackInput().value).toBe("");

    setup.auth = authState({ phase: "verifying", authorizationUrl: null });
    await publish();
    expect(screen.occurrences("Signed in")).toBe(0);
    setup.auth = authState({ phase: "succeeded", authorizationUrl: null });
    await screen.rerender(
      section({
        provider: { ...provider, status: "ready", auth: { status: "authenticated" } },
      }),
    );
    expect(screen.occurrences("Signed in")).toBe(1);
  });

  it("starts a new sign-in only after signing out of the selected account", async () => {
    resetSetup();
    setup.auth = authState({ phase: "succeeded", authorizationUrl: null });
    const logout = Promise.withResolvers<{ readonly _tag: "Success"; readonly value: undefined }>();
    setup.logoutAuth.mockReturnValueOnce(logout.promise);
    await using screen = await renderSetup({
      provider: { ...provider, status: "ready", auth: { status: "authenticated" } },
    });
    await screen.click("Switch account");
    const dialog = document.querySelector('[role="alertdialog"]');
    expect(dialog?.textContent).toContain("Sign out of Antigravity?");
    const confirm = [...(dialog?.querySelectorAll("button") ?? [])].find(
      (button) => button.textContent === "Switch account",
    );
    expect(confirm).toBeDefined();
    await act(async () => confirm?.click());
    expect(setup.logoutAuth).toHaveBeenCalledExactlyOnceWith({
      environmentId,
      input: { instanceId },
    });
    expect(setup.startAuth).not.toHaveBeenCalled();

    await act(async () => logout.resolve({ _tag: "Success", value: undefined }));
    expect(setup.startAuth).toHaveBeenCalledExactlyOnceWith({
      environmentId,
      input: expect.objectContaining({ instanceId }),
    });
  });

  it("lets the person choose a sign-in method after switching accounts", async () => {
    resetSetup();
    setup.auth = authState({
      phase: "succeeded",
      authorizationUrl: null,
      methods: [
        { id: "browser", type: "agent", name: "Browser account", description: null },
        { id: "other", type: "agent", name: "Other account", description: null },
      ],
    });
    await using screen = await renderSetup({
      provider: { ...provider, status: "ready", auth: { status: "authenticated" } },
    });
    await screen.click("Switch account");
    const dialog = document.querySelector('[role="alertdialog"]');
    const confirm = [...(dialog?.querySelectorAll("button") ?? [])].find(
      (button) => button.textContent === "Switch account",
    );
    await act(async () => confirm?.click());
    expect(setup.startAuth).not.toHaveBeenCalled();
    const method = [...document.querySelectorAll('[role="menuitem"]')].find(
      (item) => item.textContent === "Other account",
    );
    expect(method).toBeInstanceOf(HTMLElement);
    await act(async () => (method as HTMLElement).click());
    expect(setup.startAuth).toHaveBeenCalledExactlyOnceWith({
      environmentId,
      input: expect.objectContaining({ instanceId, methodId: "other" }),
    });
  });

  it("hides a revealed account when Hide private details is enabled", async () => {
    resetSetup();
    setup.auth = authState({ phase: "succeeded", authorizationUrl: null });
    const connected = {
      ...provider,
      status: "ready",
      auth: { status: "authenticated", email: "fake-account@example.invalid" },
    } as const;
    await using screen = await renderSetup({ provider: connected });
    await screen.click("Toggle account email visibility");
    expect(screen.occurrences("fake-account@example.invalid")).toBe(1);

    setup.broadcasting = true;
    await publish();
    expect(screen.occurrences("fake-account@example.invalid")).toBe(0);
    expect(screen.button("Toggle account email visibility")).toBeNull();
    expect(screen.occurrences("Signed in")).toBe(1);
  });

  it("shows how to switch an API-key account and disables account actions", async () => {
    resetSetup();
    setup.auth = authState({ phase: "idle", authorizationUrl: null });
    await using screen = await renderSetup({
      provider: {
        ...provider,
        status: "ready",
        auth: { status: "authenticated", type: "gemini-api-key" },
      },
    });
    expect(screen.occurrences("Remove or replace the API key to switch accounts.")).toBe(1);
    expect(screen.button("Sign out")?.disabled).toBe(true);
    expect(screen.button("Switch account")?.disabled).toBe(true);
  });
});

it("keeps sign-in visible when the agent manages accounts outside Fox", async () => {
  await using screen = await render(
    section({
      provider: {
        ...provider,
        auth: { status: "unknown" },
        setup: { canAuthenticate: false, canInstall: true },
      },
    }),
  );
  await expect.element(screen.getByRole("button", { name: "Sign in" })).toBeDisabled();
  await expect
    .element(screen.getByText("If Antigravity needs an account, sign in outside Fox."))
    .toBeVisible();
  expect(setup.startAuth).not.toHaveBeenCalled();
});
