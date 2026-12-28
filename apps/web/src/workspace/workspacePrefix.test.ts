import { describe, expect, it } from "vite-plus/test";
import { resolveWorkspacePrefix } from "./workspacePrefix";

const key = (key: string, overrides: Partial<KeyboardEvent> = {}) => ({
  key,
  ctrlKey: false,
  altKey: false,
  metaKey: false,
  shiftKey: false,
  repeat: false,
  ...overrides,
});

describe("workspace prefix", () => {
  it("reserves a key only when configured", () => {
    const prefix = key("b", { ctrlKey: true });
    expect(resolveWorkspacePrefix("off", null, prefix, 10).action).toBeNull();
    expect(resolveWorkspacePrefix("ctrl-b", null, prefix, 10)).toEqual({
      armedAt: 10,
      action: "prefix",
    });
    expect(resolveWorkspacePrefix("ctrl-b", 10, key("s"), 20)).toEqual({
      armedAt: null,
      action: "split",
    });
  });

  it.each([
    ["h", "left"],
    ["ArrowLeft", "left"],
    ["j", "down"],
    ["ArrowDown", "down"],
    ["k", "up"],
    ["ArrowUp", "up"],
    ["l", "right"],
    ["ArrowRight", "right"],
    ["z", "zoom"],
    ["p", "previous"],
    ["1", "1"],
    ["9", "9"],
    ['"', "split-down"],
    ["%", "split-right"],
    [",", "rename"],
    ["?", "hints"],
    ["[", "copy"],
    ["n", "next"],
    ["c", "new"],
    ["x", "close"],
  ])("handles %s during the prefix sequence, even after the hint delay", (input, action) => {
    expect(
      resolveWorkspacePrefix(
        "ctrl-space",
        10,
        key(input, {
          shiftKey: ['"', "%", "?"].includes(input),
        }),
        5_000,
      ).action,
    ).toBe(action);
  });

  it("cancels without sending unknown keys to the shell", () => {
    for (const event of [key("a"), key("Escape"), key("c", { ctrlKey: true })]) {
      expect(resolveWorkspacePrefix("ctrl-space", 10, event, 20)).toEqual({
        armedAt: null,
        action: "cancel",
      });
    }
  });

  it("sends the second prefix once, respects composition, and supports physical letter keys", () => {
    const prefix = key("b", { ctrlKey: true });
    expect(resolveWorkspacePrefix("ctrl-b", 10, prefix, 20).action).toBe("send-prefix");
    expect(resolveWorkspacePrefix("ctrl-b", 10, { ...prefix, repeat: true }, 20)).toEqual({
      armedAt: 10,
      action: "ignore",
    });
    expect(resolveWorkspacePrefix("ctrl-b", 10, key("c", { repeat: true }), 20).armedAt).toBe(10);
    expect(
      resolveWorkspacePrefix("ctrl-b", 10, key("Process", { isComposing: true }), 20).action,
    ).toBeNull();
    expect(resolveWorkspacePrefix("ctrl-b", 10, key("о", { code: "KeyJ" }), 20).action).toBe(
      "down",
    );
  });
});
