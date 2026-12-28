import type { KeybindingCommand } from "@t3tools/contracts/keybindings";
import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react";

import { useClientSettings } from "../../../hooks/useSettings";
import { shortcutLabelForCommand } from "../../../keybindings";
import { formatSnapShotShortcutLabel } from "../../../lib/snapShotShortcut";
import { primaryServerKeybindingsAtom } from "../../../state/server";
import { Kbd } from "../../ui/kbd";
import { SetupCard } from "./SetupCard";

const SHOWN = 3;

/** Three shortcuts from the person's own keymap. */
export function ReadyStep() {
  const gt = useGT();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const quickTerminal = useClientSettings((settings) => settings.quickTerminalShortcut);
  const shortcuts = (
    [
      ["commandPalette.toggle", gt`Find anything or run a command`],
      ["chat.new", gt`Start a new chat`],
      ["terminal.toggle", gt`Show or hide the terminal`],
      ["sidebar.toggle", gt`Show or hide the sidebar`],
    ] satisfies ReadonlyArray<readonly [KeybindingCommand, string]>
  ).flatMap(([command, label]) => {
    const keys = shortcutLabelForCommand(keybindings, command);
    return keys === null ? [] : [{ label, keys }];
  });
  if (quickTerminal !== null) {
    // Few people find this one by themselves, so it goes before the two for panels.
    shortcuts.splice(2, 0, {
      label: gt`Drop a terminal over any app`,
      keys: formatSnapShotShortcutLabel(quickTerminal),
    });
  }
  if (shortcuts.length === 0) return null;
  return (
    <SetupCard>
      <ul className="divide-y divide-border/60">
        {shortcuts.slice(0, SHOWN).map(({ label, keys }) => (
          <li key={label} className="flex min-h-12 items-center justify-between gap-4 text-sm">
            <span>{label}</span>
            <Kbd variant="outline">{keys}</Kbd>
          </li>
        ))}
      </ul>
    </SetupCard>
  );
}
