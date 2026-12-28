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

  it("passes unrecognized, modified, and expired continuations to the program", () => {
    expect(resolveWorkspacePrefix("ctrl-space", 10, key("a"), 20).action).toBeNull();
    expect(
      resolveWorkspacePrefix("ctrl-space", 10, key("c", { ctrlKey: true }), 20).action,
    ).toBeNull();
    expect(resolveWorkspacePrefix("ctrl-space", 10, key("x"), 5_000).action).toBeNull();
    expect(resolveWorkspacePrefix("ctrl-space", 10, key("["), 20).action).toBe("copy");
  });
});
