import { STOCK_TERMINAL_PALETTES } from "@t3tools/shared/themeCollection";
import { T } from "gt-react";
import { CheckIcon, CircleAlertIcon, FileTextIcon, XIcon } from "lucide-react";
import { useSyncExternalStore, type CSSProperties, type ReactNode } from "react";

import { useRenderedAppearance } from "../../hooks/useTheme";
import { useClientSettings } from "../../hooks/useSettings";
import { codePreviewColors } from "../../lib/codeThemes";
import {
  getAppliedTerminalPalette,
  getAppliedThemeSyntax,
  subscribeToThemeSyntax,
} from "../../themePalette";

const CODE_ROLES = ["keyword", "function", "string", "number", "comment"] as const;

function useCodeColors(): Record<(typeof CODE_ROLES)[number], string> {
  const appearance = useRenderedAppearance();
  const codeTheme = useClientSettings((settings) => settings.codeTheme);
  const syntax = useSyncExternalStore(subscribeToThemeSyntax, () =>
    getAppliedThemeSyntax(appearance),
  );
  const stock = codePreviewColors(codeTheme, appearance);
  if (codeTheme !== "fox" || syntax === undefined) return stock;
  return Object.fromEntries(
    CODE_ROLES.map((role) => [role, syntax[role]?.color ?? stock[role]]),
  ) as Record<(typeof CODE_ROLES)[number], string>;
}

function DiffLine({
  number,
  sign,
  children,
}: {
  readonly number: number;
  readonly sign: "+" | "-" | " ";
  readonly children: ReactNode;
}) {
  const kind = { "+": "addition", "-": "deletion", " ": null }[sign];
  return (
    <div
      className="flex gap-2 px-3 whitespace-pre"
      style={
        kind === null
          ? undefined
          : { backgroundColor: `color-mix(in srgb, var(--diff-${kind}) 16%, transparent)` }
      }
    >
      <span className="w-4 text-end text-muted-foreground">{number}</span>
      <span
        className="w-2"
        style={kind === null ? undefined : { color: `var(--diff-${kind}-foreground)` }}
      >
        {sign}
      </span>
      <span className="min-w-0 overflow-hidden text-ellipsis">{children}</span>
    </div>
  );
}

function TerminalSample() {
  const appearance = useRenderedAppearance();
  const palette =
    useSyncExternalStore(subscribeToThemeSyntax, getAppliedTerminalPalette) ??
    STOCK_TERMINAL_PALETTES[appearance];
  const ansi = (index: number): CSSProperties => ({ color: palette[index] });
  return (
    <div
      className="flex min-w-0 flex-col justify-between gap-2 rounded-xl border border-border p-3 font-mono text-xs leading-5 whitespace-pre"
      style={{
        backgroundColor: "var(--terminal-background)",
        color: "var(--terminal-foreground)",
      }}
    >
      {/* oxlint-disable t3code/no-untranslated-copy -- sample terminal output */}
      <div className="overflow-hidden">
        <div>
          <span style={ansi(4)}>~/fox</span> <span style={ansi(5)}>main</span>{" "}
          <span style={ansi(2)}>❯</span> vp test
        </div>
        <div>
          <span style={ansi(2)}>✓</span> 128 passed{" "}
          <span style={{ backgroundColor: "var(--terminal-selection-background)" }}>in 2.4s</span>
        </div>
        <div>
          <span style={ansi(3)}>!</span> 1 slow <span style={ansi(1)}>✗</span> 1 failed
        </div>
        <div>
          <span style={ansi(2)}>❯</span>{" "}
          <span
            className="inline-block h-3.5 w-[1ch] align-text-bottom"
            style={{ backgroundColor: "var(--terminal-cursor)" }}
          />
        </div>
      </div>
      {/* oxlint-enable t3code/no-untranslated-copy */}
      <div className="grid grid-cols-8 gap-1">
        {palette.map((color, index) => (
          <span
            // oxlint-disable-next-line react/no-array-index-key -- the 16 ANSI slots are positional and can repeat a color
            key={index}
            className="h-2.5 rounded-xs"
            style={{ backgroundColor: color }}
          />
        ))}
      </div>
    </div>
  );
}

/** A short chat and a terminal in the colours the app has now. */
export function ThemeLivePreview() {
  const code = useCodeColors();
  return (
    <div
      aria-hidden
      className="grid grid-cols-[minmax(0,3fr)_minmax(0,2fr)] gap-3 rounded-2xl border border-border bg-background p-3 text-start text-sm"
    >
      <div className="flex min-w-0 flex-col gap-2">
        <div
          className="max-w-full self-end truncate rounded-2xl px-3 py-1.5"
          style={{
            backgroundColor: "var(--message-surface)",
            color: "var(--message-foreground)",
          }}
        >
          <T>Make the greeting warmer</T>
        </div>
        <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <FileTextIcon className="size-3.5 shrink-0" />
          <span className="truncate">
            <T>
              Edited <span className="font-mono text-foreground">greet.ts</span>
            </T>
          </span>
        </div>
        {/* oxlint-disable t3code/no-untranslated-copy -- sample code */}
        <div
          className="overflow-hidden rounded-lg border border-border py-1 font-mono text-xs leading-5"
          style={{
            backgroundColor: "var(--code-background)",
            color: "var(--code-foreground)",
          }}
        >
          <DiffLine number={1} sign=" ">
            <span style={{ color: code.keyword }}>export function</span>{" "}
            <span style={{ color: code.function }}>greet</span>(name) {"{"}{" "}
            <span style={{ color: code.comment }}>{"// says hi"}</span>
          </DiffLine>
          <DiffLine number={2} sign="-">
            {"  "}
            <span style={{ color: code.keyword }}>return</span>{" "}
            <span style={{ color: code.string }}>"Hello"</span>;
          </DiffLine>
          <DiffLine number={2} sign="+">
            {"  "}
            <span style={{ color: code.keyword }}>return</span>{" "}
            <span style={{ color: code.string }}>"Welcome back"</span> + wave(
            <span style={{ color: code.number }}>3</span>);
          </DiffLine>
        </div>
        {/* oxlint-enable t3code/no-untranslated-copy */}
        <div className="flex items-center gap-3 text-xs">
          <span className="flex items-center gap-1 text-success-foreground">
            <CheckIcon className="size-3.5" />
            <T>Done</T>
          </span>
          <span className="flex items-center gap-1 text-warning-foreground">
            <CircleAlertIcon className="size-3.5" />
            <T>Needs you</T>
          </span>
          <span className="flex items-center gap-1 text-destructive-foreground">
            <XIcon className="size-3.5" />
            <T>Failed</T>
          </span>
          <span className="ms-auto rounded-full bg-primary px-3 py-1 font-medium text-primary-foreground">
            <T>Send</T>
          </span>
        </div>
      </div>
      <TerminalSample />
    </div>
  );
}
