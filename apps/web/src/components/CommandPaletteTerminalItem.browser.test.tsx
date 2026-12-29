import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { TERMINAL_KEYBINDING_COMMANDS } from "@t3tools/contracts/keybindings";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render";
import { dispatchCommandPalette, runPendingPaletteCommand } from "../commandPaletteStore";
import { useCommandPaletteTerminalItem } from "./CommandPaletteTerminalItem";
import { registerTerminalActions } from "./terminal/terminalActions";

const threadRef = {
  environmentId: EnvironmentId.make("environment"),
  threadId: ThreadId.make("thread"),
};

it("offers every terminal action and runs it for the terminal the palette opened from", async () => {
  let item: ReturnType<typeof useCommandPaletteTerminalItem> = null;
  function Harness() {
    item = useCommandPaletteTerminalItem(threadRef, {
      threadRef,
      terminalId: "term-1",
      owner: "right-panel",
    });
    return (
      <div data-terminal-owner="right-panel">
        <input aria-label="terminal" />
      </div>
    );
  }
  await using screen = await render(<Harness />);
  const run = vi.fn(() => true);
  using _registered = {
    [Symbol.dispose]: registerTerminalActions(scopedThreadKey(threadRef), run),
  };
  const items = item!.groups.flatMap((group) => group.items);
  expect(items.map(({ shortcutCommand }) => shortcutCommand)).toEqual([
    ...TERMINAL_KEYBINDING_COMMANDS,
  ]);

  await screen.getByRole("textbox").click();
  dispatchCommandPalette({ _tag: "SetOpen", open: true });
  (document.activeElement as HTMLElement).blur();
  const zoom = items.find(({ shortcutCommand }) => shortcutCommand === "terminal.zoom")!;
  if (zoom.kind === "action") await zoom.run();
  dispatchCommandPalette({ _tag: "SetOpen", open: false });
  expect(run).not.toHaveBeenCalled();
  expect(runPendingPaletteCommand()).toBe(true);
  await vi.waitFor(() =>
    expect(run.mock.calls).toEqual([["terminal.zoom", "right-panel", "term-1"]]),
  );
});
