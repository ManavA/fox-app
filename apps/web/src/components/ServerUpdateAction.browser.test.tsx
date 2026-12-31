import { RegistryContext } from "@effect/atom-react";
import { AuthSessionState } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerWaitingUpdate } from "@t3tools/contracts/server";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { act, render, type Screen } from "../../test/render";

type SessionResult = AsyncResult.AsyncResult<AuthSessionState, Error>;
const testState = vi.hoisted(() => ({
  updateServer: vi.fn(),
  toast: vi.fn(),
  sessionAtom: null as unknown,
  serverVersions: new Map<string, string>(),
  waitingUpdate: undefined as ServerWaitingUpdate | undefined,
}));

vi.mock(import("~/state/session"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    environmentSession: {
      ...actual.environmentSession,
      sessionStateAtom: (() => testState.sessionAtom) as never,
    },
  };
});
vi.mock(import("~/state/entities"), async (original) => ({
  ...(await original()),
  useServerConfigs: (() =>
    new Map(
      [...testState.serverVersions].map(([id, serverVersion]) => [
        id,
        {
          environment: { serverVersion, label: "Studio", capabilities: {} },
          waitingUpdate: testState.waitingUpdate,
        },
      ]),
    )) as never,
}));
vi.mock(import("~/state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => testState.updateServer) as never,
}));
vi.mock(import("./ui/toast"), async (original) => {
  const actual = await original();
  return { ...actual, toastManager: { ...actual.toastManager, add: testState.toast } };
});

import { resetConfirmDialogForTests } from "~/confirmDialog";
import { ConfirmDialogHost } from "./ConfirmDialogHost";
import { SidebarWaitingUpdate } from "./sidebar/SidebarWaitingUpdate";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import {
  ServerUpdateAction,
  ServerUpdatesAction,
  type ServerUpdateTarget,
} from "./ServerUpdateAction";

const decodeSessionState = Schema.decodeUnknownSync(AuthSessionState);

const legacyAuth = {
  policy: "remote-reachable",
  bootstrapMethods: ["one-time-token"],
  sessionMethods: ["bearer-access-token"],
  sessionCookieName: "t3_session",
} as const;

const currentSession = {
  authenticated: true,
  scopes: ["environment:maintain"],
  auth: {
    ...legacyAuth,
    serverUpdateScope: "environment:maintain",
  },
} as const satisfies AuthSessionState;

const success = (method: "boot-service" | "desktop-app" = "boot-service", version = "0.0.31") =>
  AsyncResult.success({ targetVersion: version, method });

let sessionAtom: Atom.Writable<SessionResult>;

function setSession(session: SessionResult) {
  appAtomRegistry.set(sessionAtom, session);
}

function setup(): Disposable {
  testState.updateServer.mockReset();
  testState.toast.mockReset();
  testState.serverVersions.clear();
  testState.waitingUpdate = undefined;
  sessionAtom = Atom.make<SessionResult>(AsyncResult.success(currentSession));
  testState.sessionAtom = sessionAtom;
  resetConfirmDialogForTests();
  return { [Symbol.dispose]: resetConfirmDialogForTests };
}

function renderUpdate(element: ReactNode) {
  return render(
    <RegistryContext.Provider value={appAtomRegistry}>{element}</RegistryContext.Provider>,
  );
}

function button(screen: Screen, name?: string) {
  const buttons = [...screen.container.querySelectorAll("button")];
  return name === undefined
    ? buttons[0]
    : buttons.find((element) => element.textContent?.trim() === name);
}

async function click(screen: Screen, name?: string) {
  await act(async () => button(screen, name)!.click());
}

function renderAction(props: Partial<Parameters<typeof ServerUpdateAction>[0]> = {}) {
  return renderUpdate(
    <ServerUpdateAction
      environmentId={"env-test" as EnvironmentId}
      serverLabel="Test server"
      selfUpdate="boot-service"
      targetVersion="0.0.31"
      {...props}
    />,
  );
}

describe("ServerUpdateAction", () => {
  it.each([
    { serverUpdateScope: undefined, scopes: ["orchestration:operate"], allowed: true },
    {
      serverUpdateScope: "environment:maintain",
      scopes: ["orchestration:operate"],
      allowed: false,
    },
  ] as const)(
    "uses the advertised update scope $serverUpdateScope with grant $scopes",
    async ({ serverUpdateScope, scopes, allowed }) => {
      using _state = setup();
      setSession(
        AsyncResult.success(
          decodeSessionState({
            ...currentSession,
            scopes,
            auth: {
              ...legacyAuth,
              ...(serverUpdateScope === undefined ? {} : { serverUpdateScope }),
            },
          }),
        ),
      );
      testState.updateServer.mockResolvedValue(success());

      await using screen = await renderAction();
      expect(button(screen, "Update")!.disabled).toBe(!allowed);
      await click(screen, "Update");

      expect(testState.updateServer).toHaveBeenCalledTimes(allowed ? 1 : 0);
    },
  );
});

describe("an update that waits for running work", () => {
  const since = "2026-01-01T00:00:00.000Z";
  const day = 24 * 60 * 60 * 1000;

  it("stays out of the sidebar for a day, then stops work only after a confirmation", async () => {
    using _state = setup();
    testState.serverVersions.set("env-test", "0.0.30");
    testState.waitingUpdate = {
      targetVersion: "0.0.31",
      since,
      blockers: [{ kind: "terminal", title: "pnpm dev" }],
    };
    testState.updateServer.mockResolvedValue(success());
    const ui = (
      <>
        <SidebarWaitingUpdate />
        <ConfirmDialogHost />
      </>
    );
    using clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse(since) + day - 60_000);
    {
      await using early = await renderUpdate(ui);
      expect(early.container.textContent).toBe("");
    }
    clock.mockReturnValue(Date.parse(since) + day);
    await using screen = await renderUpdate(ui);
    expect(screen.container.textContent).toContain("Update ready. Waits for pnpm dev.");
    clock.mockRestore();
    await click(screen, "Update now");
    await expect
      .element(page.getByRole("alertdialog").getByText("This stops pnpm dev."))
      .toBeVisible();
    expect(testState.updateServer).not.toHaveBeenCalled();
    const confirm = page.getByRole("alertdialog").getByRole("button", { name: "Update now" });
    await act(async () => (confirm.element() as HTMLElement).click());
    await vi.waitFor(() =>
      expect(testState.updateServer).toHaveBeenCalledWith({
        environmentId: "env-test",
        input: { targetVersion: "0.0.31", when: "now" },
      }),
    );
  });

  it("does not report a waiting update as done", async () => {
    using _state = setup();
    testState.updateServer.mockResolvedValue(
      AsyncResult.success({ targetVersion: "0.0.31", method: "boot-service", waiting: true }),
    );
    await using screen = await renderAction();
    await click(screen, "Update");
    expect(testState.toast).toHaveBeenCalledWith(
      expect.objectContaining({ type: "info", title: "Update ready for Test server" }),
    );
  });
});

describe("ServerUpdatesAction", () => {
  const targets: ReadonlyArray<ServerUpdateTarget> = [
    {
      environmentId: "batch-a" as EnvironmentId,
      serverLabel: "Laptop",
      selfUpdate: "boot-service",
      targetVersion: "0.0.31",
    },
    {
      environmentId: "batch-b" as EnvironmentId,
      serverLabel: "Office",
      selfUpdate: "respawn",
      targetVersion: "0.0.31",
    },
    {
      environmentId: "batch-c" as EnvironmentId,
      serverLabel: "Manual",
      selfUpdate: null,
      targetVersion: "0.0.31",
    },
  ];

  const mount = (batch = targets) => renderUpdate(<ServerUpdatesAction targets={batch} />);

  it("offers no Fox command for a server that cannot update itself", async () => {
    using _setup = setup();
    await using screen = await renderUpdate(
      <ServerUpdateAction
        environmentId={"remote" as EnvironmentId}
        serverLabel="Remote server"
        selfUpdate={null}
        targetVersion="0.0.31"
      />,
    );
    await expect
      .element(screen.getByText("Fox cannot update this server. Update it on that computer."))
      .toBeVisible();
    expect(screen.container.querySelector("button")).toBeNull();
  });

  it("names a failed machine while letting the other machine complete", async () => {
    using _state = setup();
    testState.updateServer
      .mockResolvedValueOnce(AsyncResult.failure(Cause.fail(new Error("Download failed"))))
      .mockResolvedValueOnce(success());
    await using screen = await mount();
    await click(screen, "Update all");

    expect(testState.updateServer).toHaveBeenCalledTimes(2);
    expect(testState.toast).toHaveBeenCalledWith({
      type: "error",
      title: "Laptop update failed",
      description: "Download failed",
    });
    expect(testState.toast).toHaveBeenCalledWith(
      expect.objectContaining({ type: "success", title: "Office updated" }),
    );
    expect(button(screen, "Update all")!.disabled).toBe(false);
  });

  it("skips a machine whose update would cross Stable and Nightly", async () => {
    using _state = setup();
    testState.serverVersions.set("batch-a", "0.0.30-nightly.20261001.1");
    testState.updateServer.mockResolvedValue(success());
    await using screen = await mount();
    await click(screen, "Update all");

    expect(testState.updateServer).toHaveBeenCalledTimes(1);
    expect(testState.toast).toHaveBeenCalledWith(
      expect.objectContaining({ type: "success", title: "Office updated" }),
    );
  });
});
