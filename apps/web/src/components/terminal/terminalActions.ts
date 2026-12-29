import type { TerminalKeybindingCommand } from "@t3tools/contracts/keybindings";
import { msg } from "gt-react";
import {
  ArrowDownToLineIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  ArrowUpIcon,
  ArrowDownIcon,
  ArrowLeftRightIcon,
  AppWindowIcon,
  Columns3Icon,
  ChevronsDownIcon,
  ChevronsUpIcon,
  EraserIcon,
  Maximize2Icon,
  MessageSquareIcon,
  PencilIcon,
  PlusIcon,
  SkipBackIcon,
  SkipForwardIcon,
  SquareSplitHorizontalIcon,
  SquareSplitVerticalIcon,
  SquareTerminalIcon,
  TextSearchIcon,
  TextSelectIcon,
  Trash2Icon,
  type LucideIcon,
} from "lucide-react";

import type { TerminalFocusOwner } from "../../lib/terminalFocus";

interface TerminalAction {
  /** In the palette, under "Terminal". */
  readonly title: string;
  readonly settingsLabel: string;
  readonly icon: LucideIcon;
  /** English words people may try besides the title. */
  readonly searchTerms: readonly string[];
}

/**
 * Every terminal action, in the palette's order. The keyboard, the shortcut settings and the
 * command palette all read this list; `useChatTerminalActions` says what each one does.
 */
export const TERMINAL_ACTIONS = {
  "terminal.toggle": {
    title: msg("Toggle"),
    settingsLabel: msg("Terminal: Toggle"),
    icon: SquareTerminalIcon,
    searchTerms: ["show", "hide", "open", "drawer", "shell", "console"],
  },
  "terminal.new": {
    title: msg("New"),
    settingsLabel: msg("Terminal: New"),
    icon: PlusIcon,
    searchTerms: ["open", "tab", "shell", "console"],
  },
  "terminal.split": {
    title: msg("Split right"),
    settingsLabel: msg("Terminal: Split right"),
    icon: SquareSplitHorizontalIcon,
    searchTerms: ["horizontal", "pane", "beside"],
  },
  "terminal.splitVertical": {
    title: msg("Split down"),
    settingsLabel: msg("Terminal: Split down"),
    icon: SquareSplitVerticalIcon,
    searchTerms: ["vertical", "pane", "stacked", "below"],
  },
  "terminal.zoom": {
    title: msg("Full-size pane on or off"),
    settingsLabel: msg("Terminal: Full-size pane on or off"),
    icon: Maximize2Icon,
    searchTerms: ["zoom", "maximize", "unzoom", "restore"],
  },
  "terminal.focusLeft": {
    title: msg("Focus pane left"),
    get settingsLabel() {
      return this.title;
    },
    icon: ArrowLeftIcon,
    searchTerms: ["pane", "split"],
  },
  "terminal.focusRight": {
    title: msg("Focus pane right"),
    get settingsLabel() {
      return this.title;
    },
    icon: ArrowRightIcon,
    searchTerms: ["pane", "split"],
  },
  "terminal.focusUp": {
    title: msg("Focus pane up"),
    get settingsLabel() {
      return this.title;
    },
    icon: ArrowUpIcon,
    searchTerms: ["pane", "split"],
  },
  "terminal.focusDown": {
    title: msg("Focus pane down"),
    get settingsLabel() {
      return this.title;
    },
    icon: ArrowDownIcon,
    searchTerms: ["pane", "split"],
  },
  "terminal.swapPane": {
    title: msg("Swap with next pane"),
    get settingsLabel() {
      return this.title;
    },
    icon: ArrowLeftRightIcon,
    searchTerms: ["pane", "split"],
  },
  "terminal.movePaneToTab": {
    title: msg("Move pane to new tab"),
    get settingsLabel() {
      return this.title;
    },
    icon: AppWindowIcon,
    searchTerms: ["pane", "split"],
  },
  "terminal.balancePanes": {
    title: msg("Make panes equal"),
    get settingsLabel() {
      return this.title;
    },
    icon: Columns3Icon,
    searchTerms: ["pane", "split"],
  },
  "terminal.previous": {
    title: msg("Previous"),
    settingsLabel: msg("Terminal: Previous"),
    icon: SkipBackIcon,
    searchTerms: ["switch", "cycle", "pane", "focus"],
  },
  "terminal.next": {
    title: msg("Next"),
    settingsLabel: msg("Terminal: Next"),
    icon: SkipForwardIcon,
    searchTerms: ["switch", "cycle", "pane", "focus"],
  },
  "terminal.previousCommand": {
    title: msg("Previous command"),
    settingsLabel: msg("Terminal: Previous command"),
    icon: ChevronsUpIcon,
    searchTerms: ["jump", "prompt", "scroll"],
  },
  "terminal.nextCommand": {
    title: msg("Next command"),
    settingsLabel: msg("Terminal: Next command"),
    icon: ChevronsDownIcon,
    searchTerms: ["jump", "prompt", "scroll"],
  },
  "terminal.writeMessage": {
    title: msg("Write message"),
    settingsLabel: msg("Terminal: Write message"),
    icon: MessageSquareIcon,
    searchTerms: ["prompt", "send"],
  },
  "terminal.find": {
    title: msg("Find"),
    settingsLabel: msg("Terminal: Find"),
    icon: TextSearchIcon,
    searchTerms: ["search", "output"],
  },
  "terminal.clear": {
    title: msg("Clear screen and history"),
    settingsLabel: msg("Terminal: Clear screen and history"),
    icon: EraserIcon,
    searchTerms: ["erase", "scrollback"],
  },
  "terminal.selectAll": {
    title: msg("Select all"),
    settingsLabel: msg("Terminal: Select all"),
    icon: TextSelectIcon,
    searchTerms: ["copy", "output"],
  },
  "terminal.scrollToBottom": {
    title: msg("Jump to latest"),
    settingsLabel: msg("Terminal: Jump to latest"),
    icon: ArrowDownToLineIcon,
    searchTerms: ["scroll", "bottom", "end"],
  },
  "terminal.rename": {
    title: msg("Rename"),
    settingsLabel: msg("Terminal: Rename"),
    icon: PencilIcon,
    searchTerms: ["name", "title", "tab"],
  },
  "terminal.close": {
    title: msg("Close"),
    settingsLabel: msg("Terminal: Close"),
    icon: Trash2Icon,
    searchTerms: ["kill", "stop", "exit", "pane"],
  },
} satisfies Record<TerminalKeybindingCommand, TerminalAction>;

/** Returns false when there was nothing to do, so the key goes on to the terminal's program. */
export type TerminalActionHandler = (context: {
  readonly terminalFocusOwner: TerminalFocusOwner | null;
}) => boolean | void;

export type TerminalActionHandlers = Record<TerminalKeybindingCommand, TerminalActionHandler>;

/** With `terminalId`, acts on that terminal or returns false when it is not on screen. */
type TerminalActionRunner = (
  command: TerminalKeybindingCommand,
  terminalFocusOwner: TerminalFocusOwner | null,
  terminalId?: string,
) => boolean;

const runners = new Map<string, TerminalActionRunner>();

/** Lets the palette, which is outside the chat, run a shown chat's terminal actions. */
export function registerTerminalActions(threadKey: string, run: TerminalActionRunner): () => void {
  runners.set(threadKey, run);
  return () => {
    if (runners.get(threadKey) === run) runners.delete(threadKey);
  };
}

export function runTerminalAction(
  threadKey: string,
  ...action: Parameters<TerminalActionRunner>
): boolean {
  return runners.get(threadKey)?.(...action) ?? false;
}
