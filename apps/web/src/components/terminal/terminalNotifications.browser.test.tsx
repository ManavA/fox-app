import "../../index.css";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type { TerminalSummary } from "@t3tools/contracts/terminal";
import type { AnyRouter } from "@tanstack/react-router";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import {
  __resetClientSettingsPersistenceForTests,
  __setClientSettingsForTests,
} from "../../hooks/useSettings";
import { useTerminalUiStateStore } from "../../terminalUiStateStore";
import { ToastProvider } from "../ui/toast";
import { startTerminalNotifications } from "./terminalNotifications";

const environmentId = EnvironmentId.make("env");

const summary = (finishedCommand?: TerminalSummary["finishedCommand"]): TerminalSummary => ({
  threadId: "thread",
  terminalId: "term-1",
  cwd: "/repo",
  worktreePath: null,
  status: "running",
  pid: 1,
  exitCode: null,
  exitSignal: null,
  hasRunningSubprocess: false,
  label: "Terminal 1",
  updatedAt: "2026-11-15T00:00:00.000Z",
  ...(finishedCommand ? { finishedCommand } : {}),
});

/** Hands the environment list to the first subscriber and keeps the metadata listener. */
function setup() {
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, inAppNotificationsEnabled: true });
  let emit = (_terminals: ReadonlyArray<TerminalSummary>) => {};
  let subscribed = 0;
  const registry = {
    subscribe: (_atom: unknown, listener: (value: unknown) => void) => {
      subscribed += 1;
      if (subscribed === 1) listener([environmentId]);
      else emit = (terminals) => listener(AsyncResult.success(terminals));
      return () => {};
    },
  } as unknown as AtomRegistry.AtomRegistry;
  const navigate = vi.fn(async () => {});
  const stop = startTerminalNotifications(registry, { navigate } as unknown as AnyRouter);
  return {
    emit: (terminals: ReadonlyArray<TerminalSummary>) => emit(terminals),
    navigate,
    [Symbol.dispose]: () => {
      stop();
      __resetClientSettingsPersistenceForTests();
    },
  };
}

it("tells of a failed long command and opens its terminal", async () => {
  using terminals = setup();
  await using _screen = await render(<ToastProvider>{null}</ToastProvider>);
  window.focus();
  terminals.emit([summary()]);
  terminals.emit([summary({ text: "npm test", exitCode: 1, durationMs: 75_000, finishedAt: 5 })]);

  await expect.element(page.getByText("Command failed", { exact: true })).toBeVisible();
  await expect.element(page.getByText("npm test · 1m 15s", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Open terminal" }).click();
  await vi.waitFor(() =>
    expect(
      Object.values(useTerminalUiStateStore.getState().terminalUiStateByThreadKey),
    ).toContainEqual(expect.objectContaining({ terminalOpen: true, activeTerminalId: "term-1" })),
  );
  expect(terminals.navigate).toHaveBeenCalledWith(
    expect.objectContaining({ params: { environmentId, threadId: "thread" } }),
  );
});

it("tells that a program needs the person, with the program's text as plain text", async () => {
  using terminals = setup();
  await using _screen = await render(<ToastProvider>{null}</ToastProvider>);
  window.focus();
  const programStatus = {
    state: "blocked",
    kind: "permission",
    progress: null,
    message: null,
  } as const;
  terminals.emit([summary()]);
  terminals.emit([
    {
      ...summary(),
      programStatus,
      notice: { kind: "blocked", title: null, text: "Run <b>make</b>?", at: 5 },
    },
  ]);

  await expect
    .element(page.getByText("Terminal 1: Needs your permission", { exact: true }))
    .toBeVisible();
  await expect.element(page.getByText("Run <b>make</b>?", { exact: true })).toBeVisible();
});
