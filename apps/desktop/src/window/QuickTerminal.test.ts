import { DEFAULT_CLIENT_SETTINGS, type SnapShotKeyChord } from "@t3tools/contracts/settings";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Electron from "electron";
import { afterEach, beforeEach, vi } from "vite-plus/test";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";
import * as DesktopWindow from "./DesktopWindow.ts";
import * as QuickTerminal from "./QuickTerminal.ts";

const shortcuts = {
  held: new Map<string, () => void>(),
  taken: new Set<string>(),
  register(accelerator: string, run: () => void) {
    if (this.taken.has(accelerator) || this.held.has(accelerator)) return false;
    this.held.set(accelerator, run);
    return true;
  },
  unregister(accelerator: string) {
    this.held.delete(accelerator);
  },
};

const chord = (key: string): SnapShotKeyChord => ({
  key,
  metaKey: false,
  ctrlKey: true,
  shiftKey: false,
  altKey: true,
  modKey: false,
});

function setup(options: { stored?: SnapShotKeyChord; mainOpen?: boolean } = {}) {
  const dispatchMenuAction = vi.fn(() => Effect.void);
  const activate = vi.fn();
  const layer = Layer.effect(QuickTerminal.QuickTerminal, QuickTerminal.make(shortcuts)).pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
          platform: "darwin",
        } as DesktopEnvironment.DesktopEnvironment["Service"]),
        Layer.succeed(DesktopClientSettings.DesktopClientSettings, {
          get: Effect.succeedSome({
            ...DEFAULT_CLIENT_SETTINGS,
            quickTerminalShortcut: options.stored ?? null,
          }),
        } as unknown as DesktopClientSettings.DesktopClientSettings["Service"]),
        Layer.succeed(ElectronWindow.ElectronWindow, {
          main: Effect.succeed(
            options.mainOpen === false
              ? Option.none()
              : Option.some({} as unknown as Electron.BrowserWindow),
          ),
        } as unknown as ElectronWindow.ElectronWindow["Service"]),
        Layer.succeed(DesktopWindow.DesktopWindow, {
          dispatchMenuAction,
          activate: Effect.sync(activate),
        } as unknown as DesktopWindow.DesktopWindow["Service"]),
      ),
    ),
  );
  return { layer, dispatchMenuAction, activate };
}

describe("QuickTerminal", () => {
  beforeEach(() => {
    shortcuts.held.clear();
    shortcuts.taken.clear();
  });
  afterEach(() => vi.clearAllMocks());

  it.effect("holds no shortcut until one is set, and releases it when it is cleared", () =>
    Effect.gen(function* () {
      const quickTerminal = yield* QuickTerminal.QuickTerminal;
      yield* quickTerminal.initialize;
      expect([...shortcuts.held.keys()]).toEqual([]);
      yield* quickTerminal.configure(chord("t"));
      expect([...shortcuts.held.keys()]).toEqual(["Control+Alt+T"]);
      yield* quickTerminal.configure(null);
      expect([...shortcuts.held.keys()]).toEqual([]);
    }).pipe(Effect.provide(setup().layer)),
  );

  it.effect("keeps the working shortcut when another app has the new one", () =>
    Effect.gen(function* () {
      const quickTerminal = yield* QuickTerminal.QuickTerminal;
      yield* quickTerminal.initialize;
      shortcuts.taken.add("Control+Alt+Y");
      const state = yield* quickTerminal.configure(chord("y"));
      expect(state).toEqual({
        supported: true,
        registered: true,
        message: "This shortcut is already used by the system or another app.",
      });
      expect([...shortcuts.held.keys()]).toEqual(["Control+Alt+T"]);
    }).pipe(Effect.provide(setup({ stored: chord("t") }).layer)),
  );

  it.effect.each([{ mainOpen: true }, { mainOpen: false }])(
    "asks the page to toggle, or opens the app when it has no window (open: $mainOpen)",
    ({ mainOpen }) => {
      const { layer, dispatchMenuAction, activate } = setup({ stored: chord("t"), mainOpen });
      return Effect.gen(function* () {
        yield* (yield* QuickTerminal.QuickTerminal).initialize;
        shortcuts.held.get("Control+Alt+T")!();
        yield* Effect.promise(() =>
          vi.waitFor(() => {
            expect(dispatchMenuAction.mock.calls.length + activate.mock.calls.length).toBe(1);
          }),
        );
        expect(activate).toHaveBeenCalledTimes(mainOpen ? 0 : 1);
      }).pipe(Effect.provide(layer));
    },
  );
});
