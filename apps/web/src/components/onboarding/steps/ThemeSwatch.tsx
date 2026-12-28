import { useGT } from "gt-react";

import type { ThemeAppearance } from "../../../themePalette";
import type { ThemeCardPreviewColors } from "../../settings/ThemePreviewCircles";

const PROMPT = "~/fox ❯";
const COMMAND = "git push";
const TEXT = { light: "#18181b", dark: "#f4f4f5" } as const;

/** A theme as it looks in use: a line of text, a prompt and its colors. */
export function ThemeSwatch({
  colors,
  appearance,
}: {
  readonly colors: ThemeCardPreviewColors;
  readonly appearance: ThemeAppearance;
}) {
  const gt = useGT();
  const palette = [
    colors.sidebar,
    colors.surface,
    colors.messageSurface,
    colors.accentSurface,
    colors.messageAction,
  ];
  return (
    <span
      aria-hidden
      className="flex h-24 flex-col justify-between rounded-lg border border-border/60 p-2.5 text-start"
      style={{ backgroundColor: colors.canvas, color: TEXT[appearance] }}
    >
      <span className="truncate text-xs">{gt`The tests pass.`}</span>
      <span className="truncate font-mono text-2xs">
        <span
          style={{
            color: `color-mix(in oklab, ${colors.messageAction} 65%, ${TEXT[appearance]})`,
          }}
        >
          {PROMPT}
        </span>{" "}
        {COMMAND}
      </span>
      <span className="flex gap-1">
        {palette.map((color, at) => (
          <span
            // oxlint-disable-next-line react/no-array-index-key -- fixed places, and two can be alike
            key={at}
            className="size-3.5 rounded-full border border-black/10"
            style={{ backgroundColor: color }}
          />
        ))}
      </span>
    </span>
  );
}
