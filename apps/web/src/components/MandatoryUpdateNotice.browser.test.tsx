import { RegistryProvider } from "@effect/atom-react";
import type { DesktopUpdateState } from "@t3tools/contracts/ipc";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render";

const NOW = new Date(2026, 11, 30, 14);
const inMinutes = (minutes: number) => NOW.getTime() + minutes * 60_000;

const ready: DesktopUpdateState = {
  enabled: true,
  automatic: false,
  beta: false,
  status: "downloaded",
  channel: "latest",
  currentVersion: "2.0.0",
  hostArch: "arm64",
  appArch: "arm64",
  runningUnderArm64Translation: false,
  availableVersion: "2.0.1",
  downloadedVersion: "2.0.1",
  releaseNotes: [{ version: "2.0.1", items: ["Chats open faster."], totalItems: 1 }],
  omittedReleaseCount: 0,
  downloadPercent: null,
  checkedAt: null,
  message: null,
  errorContext: null,
  canRetry: false,
  schedule: { mandatory: true, countdownUntil: inMinutes(7), endsWorkAt: inMinutes(60) },
};

async function show(change: Partial<DesktopUpdateState>, bridge: Record<string, unknown> = {}) {
  const state = { ...ready, ...change };
  const known: Record<string, unknown> = {
    getLocalEnvironmentBootstraps: () => [],
    getSystemLocale: () => "en",
    getUpdateState: async () => state,
    ...bridge,
  };
  vi.setSystemTime(NOW);
  vi.stubGlobal(
    "desktopBridge",
    new Proxy(known, {
      get: (_, name) =>
        known[String(name)] ??
        (String(name).startsWith("on") ? () => () => undefined : () => Promise.resolve(null)),
    }),
  );
  vi.resetModules();
  const { MandatoryUpdateNotice } = await import("./MandatoryUpdateNotice");
  const screen = await render(
    <RegistryProvider>
      <MandatoryUpdateNotice />
    </RegistryProvider>,
  );
  return Object.assign(screen, {
    [Symbol.asyncDispose]: async () => {
      await screen.unmount();
      screen.container.remove();
      vi.useRealTimers();
      vi.unstubAllGlobals();
    },
  });
}

it("counts down, says what is new and installs at once, without a way to close it", async () => {
  const installUpdate = vi.fn(async () => ({ accepted: true, completed: true, state: ready }));
  await using screen = await show({}, { installUpdate });
  await expect.element(screen.getByText("Fox must update now")).toBeVisible();
  await expect.element(screen.getByText("Installing in 7 min")).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: /Dismiss|Close/ }))
    .not.toBeInTheDocument();
  await screen.getByRole("button", { name: "What is new" }).click();
  await expect.element(screen.getByText("Chats open faster.")).toBeVisible();
  await screen.getByRole("button", { name: "Update now" }).click();
  expect(installUpdate).toHaveBeenCalledOnce();
});

it("says what it waits for and when it waits no longer", async () => {
  const waitsFor = { kind: "run", title: "Fix login", since: NOW.toISOString() } as never;
  await using screen = await show({
    schedule: {
      mandatory: true,
      countdownUntil: inMinutes(-5),
      endsWorkAt: inMinutes(45),
      blockers: [waitsFor],
    },
  });
  await expect.element(screen.getByText(/Fix login/)).toBeVisible();
  await expect
    .element(screen.getByText("Fox waits until 14:45, then stops the work."))
    .toBeVisible();
});

it("says that it downloads on a connection that can cost money", async () => {
  await using screen = await show({
    status: "downloading",
    downloadedVersion: null,
    downloadPercent: 40,
    schedule: { mandatory: true, metered: true },
  });
  await expect.element(screen.getByText(/Downloading… 40%/)).toBeVisible();
  await expect.element(screen.getByText(/This connection can cost money/)).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Update now" })).toBeDisabled();
});

it("says what went wrong and offers the release page", async () => {
  const openExternal = vi.fn(async () => true);
  await using screen = await show(
    {
      errorContext: "install",
      message: "No space left.",
      schedule: { mandatory: true },
    },
    { openExternal },
  );
  await expect.element(screen.getByText(/No space left. Fox tries again by itself./)).toBeVisible();
  await screen.getByRole("button", { name: "Open release page" }).click();
  expect(openExternal).toHaveBeenCalledWith(
    "https://github.com/ManavA/fox-app/releases/tag/v2.0.1",
  );
});

it("counts down to the next try and still says what went wrong", async () => {
  await using screen = await show({ errorContext: "install", message: "No space left." });
  await expect.element(screen.getByText(/No space left./)).toBeVisible();
  await expect.element(screen.getByText("Installing in 7 min")).toBeVisible();
});

it("asks at the first click whether to stop the work", async () => {
  const blockers = [{ kind: "chat", title: "Fix login", since: NOW.toISOString() }];
  const waiting = {
    ...ready,
    waiting: { target: "app", since: NOW.toISOString(), blockers },
  } as DesktopUpdateState;
  let state = ready;
  const installUpdate = async () => ({
    accepted: true,
    completed: false,
    state: (state = waiting),
  });
  const switchNow = vi.fn(async () => undefined);
  await using screen = await show(
    {},
    { installUpdate, switchNow, getUpdateState: async () => state },
  );
  const { confirmDialogsFor } = await import("../confirmDialog");
  const dialogs = confirmDialogsFor(window);
  using stack = new DisposableStack();
  stack.defer(dialogs.subscribe(() => undefined));
  await screen.getByRole("button", { name: "Update now" }).click();
  await expect
    .poll(() => dialogs.read())
    .toMatchObject({ status: "confirming", message: "Update now? This stops Fix login." });
  expect(switchNow).not.toHaveBeenCalled();
  dialogs.respond(dialogs.read(), true);
  await expect.poll(() => switchNow.mock.calls.length).toBe(1);
});

it("says what it waits for after the person chose to keep the work", async () => {
  await using screen = await show({
    waiting: {
      target: "app",
      since: NOW.toISOString(),
      blockers: [{ kind: "chat", title: "Fix login", since: NOW.toISOString() }],
    } as never,
  });
  await expect.element(screen.getByText("Installing in 7 min")).toBeVisible();
  await expect.element(screen.getByText(/Waits for: Fix login/)).toBeVisible();
});

it("closes for an hour where Fox cannot install the update itself", async () => {
  const manual = { enabled: false, status: "manual", downloadedVersion: null } as const;
  const setUpdatePreferences = vi.fn(async () => undefined);
  {
    await using screen = await show(
      { ...manual, schedule: { mandatory: true } },
      { setUpdatePreferences },
    );
    await expect.element(screen.getByText(/does not install updates on Linux/)).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Update now" }))
      .not.toBeInTheDocument();
    await screen.getByRole("button", { name: "Hide for 1 hour" }).click();
    expect(setUpdatePreferences).toHaveBeenCalledWith({ postpone: "hour" });
  }
  await using hidden = await show({
    ...manual,
    schedule: { mandatory: true, postponeUntil: inMinutes(60) },
  });
  await expect.element(hidden.getByText("Fox must update now")).not.toBeInTheDocument();
});

it("is silent during the first day", async () => {
  await using screen = await show({ schedule: { countdownUntil: inMinutes(5) } });
  await expect.element(screen.getByText("Fox must update now")).not.toBeInTheDocument();
});
