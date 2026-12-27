import type { TerminalLook, TerminalLookColors } from "@t3tools/contracts/terminalLook";
import { T, useGT, useMessages, msg } from "gt-react";

import { DEFAULT_CODE_FONT_STACK, appearanceFontStack } from "../../appearanceFonts";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";

function LookPreview({
  colors,
  fontFamily,
  cursorStyle,
}: {
  colors: TerminalLookColors;
  fontFamily: string | undefined;
  cursorStyle: TerminalLook["cursorStyle"];
}) {
  const { background, foreground, palette } = colors;
  return (
    <div
      aria-hidden
      dir="ltr"
      className="min-w-0 flex-1 overflow-hidden rounded-lg border border-border/70 px-3 py-2.5 text-xs leading-5 whitespace-pre"
      style={{
        background,
        color: foreground,
        fontFamily: appearanceFontStack(fontFamily ?? "", DEFAULT_CODE_FONT_STACK),
      }}
    >
      <div>
        {}
        <span style={{ color: palette[4] }}>~/app</span>{" "}
        <span style={{ color: palette[2] }}>$</span>{" "}
        {/* oxlint-disable-next-line t3code/no-untranslated-copy -- sample terminal output */}
        git status
        <span
          className={cn(
            "ms-1 inline-block align-text-bottom",
            cursorStyle === "bar" ? "h-3.5 w-0.5" : "w-[1ch]",
            cursorStyle === "underline" ? "h-0.5" : "h-3.5",
          )}
          style={{ background: colors.cursor ?? foreground }}
        />
      </div>
      <div className="mt-2 grid w-fit grid-cols-8 gap-1">
        {palette.map((color, index) => (
          // oxlint-disable-next-line react/no-array-index-key -- the 16 ANSI slots are positional and can repeat a color
          <span key={index} className="size-3 rounded-sm" style={{ background: color }} />
        ))}
      </div>
    </div>
  );
}

/** What Fox takes from a look, in a few words. */
function useLookSummary(look: TerminalLook): string {
  const gt = useGT();
  const m = useMessages();
  const details = [
    look.fontFamily?.split(",")[0]?.trim(),
    look.fontSize === undefined ? undefined : gt`${{ size: look.fontSize }} px`,
    look.cursorStyle === undefined
      ? undefined
      : m(
          {
            block: msg("block cursor"),
            bar: msg("bar cursor"),
            underline: msg("underline cursor"),
          }[look.cursorStyle],
        ),
  ].filter((detail) => detail !== undefined);
  return [gt`Terminal colors`, ...details].join(" · ");
}

/** A look on one line, for a page that has other choices too. */
export function TerminalLookRow({
  look,
  actionLabel,
  disabled,
  onUse,
  onUndo,
}: {
  look: TerminalLook;
  actionLabel: string;
  disabled: boolean;
  onUse: () => void;
  /** Set while the look is on. */
  onUndo: (() => void) | null;
}) {
  const gt = useGT();
  const summary = useLookSummary(look);
  const colors = look.dark ?? look.light;
  return (
    <section
      aria-label={gt`Ghostty look`}
      className="flex items-center gap-3 rounded-xl border border-border/70 bg-card/50 px-3 py-2"
    >
      {colors ? (
        <span
          aria-hidden
          className="grid shrink-0 grid-cols-4 gap-1 rounded-lg border border-border/60 p-1.5"
          style={{ background: colors.background }}
        >
          {colors.palette.slice(0, 8).map((color, index) => (
            // oxlint-disable-next-line react/no-array-index-key -- the ANSI slots are positional and can repeat a color
            <span key={index} className="size-2 rounded-xs" style={{ background: color }} />
          ))}
        </span>
      ) : null}
      <div className="min-w-0 flex-1">
        <p dir="auto" className="truncate text-sm font-medium">
          {look.name}
        </p>
        <p className="truncate text-xs text-muted-foreground">{summary}</p>
      </div>
      <Button size="sm" variant="outline" disabled={disabled} onClick={onUndo ?? onUse}>
        {onUndo ? <T context="button, takes back a change">Undo</T> : actionLabel}
      </Button>
    </section>
  );
}

/** A look found in another terminal app, what Fox takes from it, and what it leaves behind. */
export function TerminalLookCard({
  look,
  actionLabel,
  onUse,
}: {
  look: TerminalLook;
  actionLabel: string;
  onUse: () => void;
}) {
  const gt = useGT();
  const summary = useLookSummary(look);
  return (
    <section
      aria-label={actionLabel}
      className="space-y-3 rounded-xl border border-border/80 bg-muted/20 p-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <p dir="auto" className="truncate text-sm font-medium">
            {look.name}
          </p>
          <p className="truncate text-xs text-muted-foreground">{summary}</p>
        </div>
        <Button size="sm" onClick={onUse}>
          {actionLabel}
        </Button>
      </div>
      <div className="flex gap-3">
        {[look.light, look.dark].map((colors, index) =>
          colors ? (
            <LookPreview
              key={index === 0 ? "light" : "dark"}
              colors={colors}
              fontFamily={look.fontFamily}
              cursorStyle={look.cursorStyle}
            />
          ) : null,
        )}
      </div>
      {look.missing.length > 0 ? (
        <p className="text-xs text-warning-foreground">
          {gt`Not found, so left out: ${{ names: look.missing.join(", ") }}`}
        </p>
      ) : null}
      {look.notCarried.length > 0 ? (
        <p className="text-xs text-muted-foreground">
          <T>These settings have no match in Fox and stay behind:</T>{" "}
          <span dir="ltr">{look.notCarried.join(", ")}</span>
        </p>
      ) : null}
    </section>
  );
}
