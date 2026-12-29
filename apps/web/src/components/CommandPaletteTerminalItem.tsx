import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { TERMINAL_KEYBINDING_COMMANDS } from "@t3tools/contracts/keybindings";
import { mSource, useGT, useMessages } from "gt-react";
import { SquareTerminalIcon } from "lucide-react";

import { runAfterCommandPalette } from "../commandPaletteStore";
import type { FocusedTerminal } from "../lib/terminalFocus";
import {
  ADDON_ICON_CLASS,
  ITEM_ICON_CLASS,
  type CommandPaletteActionItem,
  type CommandPaletteSubmenuItem,
} from "./CommandPalette.logic";
import { runTerminalAction, TERMINAL_ACTIONS } from "./terminal/terminalActions";
import { toastManager } from "./ui/toast";

/**
 * "Terminal": what the open thread's terminals can do. A search lists the actions directly. The
 * terminal the palette opened from is the only one an action may use.
 */
export function useCommandPaletteTerminalItem(
  threadRef: ScopedThreadRef | null,
  focused: FocusedTerminal | null,
): CommandPaletteSubmenuItem | null {
  const gt = useGT();
  const messages = useMessages();
  if (!threadRef) return null;
  const threadKey = scopedThreadKey(threadRef);
  const items = TERMINAL_KEYBINDING_COMMANDS.map((command): CommandPaletteActionItem => {
    const { title, icon: Icon, searchTerms } = TERMINAL_ACTIONS[command];
    return {
      kind: "action",
      value: `terminal-action:${command}`,
      title: messages(title),
      searchTerms: [messages(title), mSource(title), ...searchTerms],
      icon: <Icon className={ITEM_ICON_CLASS} />,
      shortcutCommand: command,
      shortcutContext: { terminalFocus: true },
      run: async () =>
        runAfterCommandPalette(() => {
          if (!focused) runTerminalAction(threadKey, command, null);
          else if (!runTerminalAction(threadKey, command, focused.owner, focused.terminalId))
            toastManager.add({ type: "info", title: gt`That terminal is no longer open here.` });
        }),
    };
  });
  return {
    kind: "submenu",
    value: "terminal-actions",
    title: gt`Terminal`,
    searchTerms: ["terminal", "shell", "console"],
    icon: <SquareTerminalIcon className={ITEM_ICON_CLASS} />,
    addonIcon: <SquareTerminalIcon className={ADDON_ICON_CLASS} />,
    groups: [{ value: "terminal-actions", label: gt`Terminal`, items }],
  };
}
