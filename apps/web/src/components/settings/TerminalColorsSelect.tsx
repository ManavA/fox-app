import type { TerminalLook } from "@t3tools/contracts/terminalLook";
import { terminalLookTheme } from "@t3tools/shared/terminalLook";
import { useGT, useMessages } from "gt-react";

import { persistClientSettingsPatch, useClientSettings } from "../../hooks/useSettings";
import { saveTerminalLook } from "../../lib/terminalLook";
import { getThemeDefinition, TERMINAL_COLORS_OF_THEME } from "../../themePalette";
import {
  Select,
  SelectGroup,
  SelectGroupLabel,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../ui/select";
import { useThemeGroups } from "./themeGroups";

/** Where the terminal takes its colours from: the app's theme, or one of its own. */
export function TerminalColorsSelect({
  look,
  className,
}: {
  /** The look of the Ghostty on this computer. */
  readonly look: TerminalLook | null;
  readonly className?: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const groups = useThemeGroups();
  const terminalColors = useClientSettings((settings) => settings.terminalColors);
  const lookTheme = look === null ? null : terminalLookTheme(look, m);
  const match = gt`Match the theme`;
  const current =
    terminalColors === TERMINAL_COLORS_OF_THEME ? null : getThemeDefinition(terminalColors);
  return (
    <Select
      value={current?.id ?? TERMINAL_COLORS_OF_THEME}
      onValueChange={(value) => {
        if (value === null) return;
        if (look !== null && value === lookTheme?.id) saveTerminalLook(look, m);
        persistClientSettingsPatch({ terminalColors: value });
      }}
    >
      <SelectTrigger aria-label={gt`Terminal colors`} size="sm" className={className}>
        <SelectValue>{current?.label ?? match}</SelectValue>
      </SelectTrigger>
      <SelectPopup alignItemWithTrigger={false}>
        <SelectItem hideIndicator value={TERMINAL_COLORS_OF_THEME}>
          {match}
        </SelectItem>
        {lookTheme === null ? null : (
          <SelectItem hideIndicator value={lookTheme.id}>
            {gt`Your Ghostty: ${{ name: lookTheme.label }}`}
          </SelectItem>
        )}
        {groups.map((group) => {
          const own = group.choices.filter(
            ({ id, theme }) => theme?.terminalPalette !== undefined && id !== lookTheme?.id,
          );
          return own.length === 0 ? null : (
            <SelectGroup key={group.id}>
              <SelectGroupLabel>{group.label}</SelectGroupLabel>
              {own.map(({ id, label }) => (
                <SelectItem hideIndicator key={id} value={id!}>
                  {label}
                </SelectItem>
              ))}
            </SelectGroup>
          );
        })}
      </SelectPopup>
    </Select>
  );
}
