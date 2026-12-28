import {
  compileResolvedKeybindingsConfig,
  mergeWithDefaultKeybindings,
} from "@t3tools/shared/keybindings";
import { describe, expect, it } from "vite-plus/test";
import { resolveWorkspaceShortcut } from "./workspaceShortcuts";

const mod = /Mac/.test(navigator.platform) ? { metaKey: true } : { ctrlKey: true };
const keydown = (key: string, modifiers?: KeyboardEventInit) => ({
  key,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  ...modifiers,
});

describe("workspace shortcuts", () => {
  it("cycles and jumps to tabs when desktop delivers the stock shortcuts", () => {
    const bindings = mergeWithDefaultKeybindings([]);
    const context = { isDesktop: true };
    for (const [event, action] of [
      [keydown("Tab", { ctrlKey: true }), { kind: "cycle", step: 1 }],
      [keydown("Tab", { ctrlKey: true, shiftKey: true }), { kind: "cycle", step: -1 }],
      [keydown("9", mod), { kind: "jump", index: 8 }],
    ] as const) {
      expect(resolveWorkspaceShortcut(event, bindings, context)).toEqual(action);
    }
  });

  it("leaves a customized shortcut with its assigned command", () => {
    const bindings = mergeWithDefaultKeybindings(
      compileResolvedKeybindingsConfig([
        { key: "ctrl+tab", command: "sidebar.toggle" },
        { key: "mod+w", command: "editor.openFavorite" },
        { key: "mod+t", command: "rightPanel.new", when: "editableFocus" },
      ]),
    );
    expect(
      resolveWorkspaceShortcut(keydown("Tab", { ctrlKey: true }), bindings, { isDesktop: true }),
    ).toBeNull();
    expect(resolveWorkspaceShortcut(keydown("w", mod), bindings, {})).toBeNull();
    expect(
      resolveWorkspaceShortcut(keydown("t", mod), bindings, {
        editableFocus: true,
      }),
    ).toBeNull();
  });
  it("does not restore the old chord when a user moves the new-panel shortcut", () => {
    const bindings = mergeWithDefaultKeybindings(
      compileResolvedKeybindingsConfig([{ key: "mod+alt+t", command: "rightPanel.new" }]),
    );
    expect(resolveWorkspaceShortcut(keydown("t", mod), bindings, {})).toBeNull();
  });
});
