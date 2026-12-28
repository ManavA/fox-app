import { useGT } from "gt-react";
import { MoonIcon, SunIcon } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { endThemePreview, previewTheme } from "../../hooks/useTheme";
import { cn } from "../../lib/utils";
import type { ThemeAppearance } from "../../themePalette";
import { swatchColorsOf, type ThemeChoice, type ThemeChoiceGroup } from "./themeGroups";

// Long enough that a pointer on its way elsewhere does not recolour the whole app.
const HOVER_PREVIEW_DELAY_MS = 120;

function ThemeSwatch({
  choice,
  appearance,
}: {
  readonly choice: ThemeChoice;
  readonly appearance: ThemeAppearance;
}) {
  const colors = swatchColorsOf(choice.theme, appearance);
  return (
    <span
      aria-hidden
      className="flex h-11 items-center justify-between gap-2 rounded-lg border px-2.5"
      style={{ backgroundColor: colors.canvas, borderColor: colors.line, color: colors.text }}
    >
      <span className="text-sm font-semibold">
        A<span style={{ color: colors.accent }}>a</span>
      </span>
      <span className="flex gap-1">
        {colors.signals.map((color, index) => (
          <span
            // oxlint-disable-next-line react/no-array-index-key -- fixed places, and two can be alike
            key={index}
            className="size-2 rounded-full"
            style={{ backgroundColor: color }}
          />
        ))}
      </span>
    </span>
  );
}

const keyOf = (choice: ThemeChoice) => choice.id ?? "stock";

/**
 * All themes as swatches, by group. The theme under the pointer, or under the arrow keys, colours
 * the whole app; a click or Enter chooses it, and Escape or leaving brings the chosen one back.
 */
export function ThemePicker({
  groups,
  appearance,
  owners,
  onChoose,
  terminalExtra,
  className,
}: {
  readonly groups: ReadonlyArray<ThemeChoiceGroup>;
  /** The side that a light and dark pair shows, and that a preview uses. */
  readonly appearance: ThemeAppearance;
  /** The themes in use for light and for dark; null stands for the stock look. */
  readonly owners: Readonly<Record<ThemeAppearance, string | null>>;
  readonly onChoose: (choice: ThemeChoice) => void;
  /** Goes with the swatches of the Terminal group. */
  readonly terminalExtra?: ReactNode;
  readonly className?: string;
}) {
  const gt = useGT();
  const rootRef = useRef<HTMLDivElement>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [focusedKey, setFocusedKey] = useState<string | null>(null);

  const choices = groups.flatMap((group) => group.choices);
  const selected = choices.filter(({ id }) => id === owners.light || id === owners.dark);
  const isMix = owners.light !== owners.dark;
  const tabStop =
    choices.find((choice) => keyOf(choice) === focusedKey) ?? selected[0] ?? choices[0];

  const stopHover = () => {
    if (hoverTimer.current !== null) clearTimeout(hoverTimer.current);
    hoverTimer.current = null;
  };
  const show = (choice: ThemeChoice) => {
    stopHover();
    if (choice.id === owners[appearance]) endThemePreview();
    else previewTheme(choice.id ?? appearance, appearance);
  };
  const restore = () => {
    stopHover();
    endThemePreview();
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a preview must not outlive the picker
  useEffect(
    () => () => {
      if (hoverTimer.current !== null) clearTimeout(hoverTimer.current);
      endThemePreview();
    },
    [],
  );

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      if (!endThemePreview()) return;
      event.preventDefault();
      event.stopPropagation();
      setFocusedKey(null);
      return;
    }
    const tiles = [
      ...(rootRef.current?.querySelectorAll<HTMLButtonElement>("[data-theme-choice]") ?? []),
    ];
    const at = tiles.findIndex((tile) => tile === document.activeElement);
    if (at < 0) return;
    const next = nextTile(tiles, at, event.key);
    if (next === null) return;
    event.preventDefault();
    event.stopPropagation();
    const choice = choices.find((candidate) => keyOf(candidate) === next.dataset.themeChoice);
    if (!choice) return;
    next.focus();
    next.scrollIntoView({ block: "nearest" });
    setFocusedKey(keyOf(choice));
    show(choice);
  };

  return (
    <div
      ref={rootRef}
      role="radiogroup"
      aria-label={gt`Theme`}
      className={cn("space-y-4", className)}
      onKeyDown={onKeyDown}
      onMouseLeave={restore}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) restore();
      }}
    >
      {groups.map((group) => (
        <section key={group.id} aria-label={group.label} className="space-y-1.5">
          <h4 className="text-xs font-medium text-muted-foreground">{group.label}</h4>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(8rem,1fr))] gap-2">
            {group.choices.map((choice) => {
              const inLight = owners.light === choice.id;
              const inDark = owners.dark === choice.id;
              return (
                <button
                  key={keyOf(choice)}
                  type="button"
                  role="radio"
                  aria-checked={inLight || inDark}
                  data-theme-choice={keyOf(choice)}
                  tabIndex={choice === tabStop ? 0 : -1}
                  onClick={() => {
                    stopHover();
                    setFocusedKey(null);
                    onChoose(choice);
                  }}
                  onMouseEnter={() => {
                    stopHover();
                    hoverTimer.current = setTimeout(() => show(choice), HOVER_PREVIEW_DELAY_MS);
                  }}
                  className={cn(
                    "flex min-w-0 cursor-pointer flex-col gap-1 rounded-xl border border-transparent p-1 text-start outline-none hover:bg-accent/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-foreground/60",
                    (inLight || inDark) && "ring-2 ring-primary ring-inset",
                  )}
                >
                  <ThemeSwatch choice={choice} appearance={appearance} />
                  <span className="flex items-center gap-1 px-1 text-xs text-foreground">
                    <span dir="auto" className="truncate">
                      {choice.label}
                    </span>
                    {isMix && inLight ? (
                      <SunIcon aria-label={gt`Used for light`} className="size-3 shrink-0" />
                    ) : null}
                    {isMix && inDark ? (
                      <MoonIcon aria-label={gt`Used for dark`} className="size-3 shrink-0" />
                    ) : null}
                  </span>
                </button>
              );
            })}
          </div>
          {group.id === "terminal" ? terminalExtra : null}
        </section>
      ))}
    </div>
  );
}

/** The tile an arrow key leads to: along the row, or the nearest one in the row above or below. */
function nextTile(
  tiles: ReadonlyArray<HTMLButtonElement>,
  at: number,
  key: string,
): HTMLButtonElement | null {
  const current = tiles[at]!;
  switch (key) {
    case "ArrowRight":
      return tiles[at + 1] ?? current;
    case "ArrowLeft":
      return tiles[at - 1] ?? current;
    case "Home":
      return tiles[0]!;
    case "End":
      return tiles.at(-1)!;
    case "ArrowDown":
    case "ArrowUp": {
      const from = current.getBoundingClientRect();
      const others = tiles
        .map((tile) => ({ tile, box: tile.getBoundingClientRect() }))
        .filter(({ box }) =>
          key === "ArrowDown" ? box.top > from.top + 4 : box.top < from.top - 4,
        );
      const rowTop =
        key === "ArrowDown"
          ? Math.min(...others.map(({ box }) => box.top))
          : Math.max(...others.map(({ box }) => box.top));
      return (
        others
          .filter(({ box }) => Math.abs(box.top - rowTop) < 4)
          .toSorted(
            (first, second) =>
              Math.abs(first.box.left - from.left) - Math.abs(second.box.left - from.left),
          )[0]?.tile ?? current
      );
    }
    default:
      return null;
  }
}
