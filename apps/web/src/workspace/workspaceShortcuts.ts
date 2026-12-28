import type { ResolvedKeybindingsConfig } from "@t3tools/contracts/keybindings";
import { DEFAULT_RESOLVED_KEYBINDINGS } from "@t3tools/shared/keybindings";
import {
  resolveShortcutBinding,
  threadJumpIndexFromCommand,
  type ShortcutEventLike,
  type ShortcutMatchContext,
} from "../keybindings";

export function resolveWorkspaceShortcut(
  event: ShortcutEventLike & Partial<Pick<KeyboardEvent, "isComposing" | "keyCode">>,
  bindings: ResolvedKeybindingsConfig,
  context: Partial<ShortcutMatchContext>,
) {
  if (event.isComposing || event.keyCode === 229) return null;
  const stock =
    resolveShortcutBinding(event, DEFAULT_RESOLVED_KEYBINDINGS, {
      context: { ...context, rightPanelOpen: true },
    }) ??
    (context.terminalFocus
      ? resolveShortcutBinding(event, DEFAULT_RESOLVED_KEYBINDINGS, {
          context: { ...context, rightPanelOpen: true, terminalFocus: false },
          matchCommand: (command) => command === "rightPanel.new",
        })
      : null);
  if (!stock) return null;
  const command = stock.command;
  const jump = threadJumpIndexFromCommand(command);
  const action =
    command === "rightPanel.new"
      ? { kind: "new" as const }
      : command === "rightPanel.close" || command === "terminal.close"
        ? { kind: "close" as const }
        : (command === "thread.next" || command === "thread.previous") &&
            stock.shortcut.key === "tab"
          ? { kind: "cycle" as const, step: command === "thread.next" ? 1 : -1 }
          : jump === null
            ? null
            : { kind: "jump" as const, index: jump };
  if (!action) return null;

  const configured = resolveShortcutBinding(event, bindings, { context });
  const effective =
    configured ??
    (action.kind === "new"
      ? resolveShortcutBinding(event, bindings, {
          context: { ...context, rightPanelOpen: true, terminalFocus: false },
        })
      : null);
  return effective?.command === command &&
    JSON.stringify(effective.whenAst) === JSON.stringify(stock.whenAst)
    ? action
    : null;
}
