import * as Schema from "effect/Schema";

export const TerminalCursorStyle = Schema.Literals(["block", "bar", "underline"]);
export type TerminalCursorStyle = typeof TerminalCursorStyle.Type;

/** Colors as `#rrggbb`. */
export const TerminalLookColors = Schema.Struct({
  background: Schema.String,
  foreground: Schema.String,
  cursor: Schema.optionalKey(Schema.String),
  selection: Schema.optionalKey(Schema.String),
  palette: Schema.Array(Schema.String),
});
export type TerminalLookColors = typeof TerminalLookColors.Type;

/** What another terminal app's settings say about how the terminal looks. */
export const TerminalLook = Schema.Struct({
  source: Schema.Literals(["ghostty", "iterm2"]),
  name: Schema.String,
  /** At least one of the two is present. */
  light: Schema.optionalKey(TerminalLookColors),
  dark: Schema.optionalKey(TerminalLookColors),
  /** Comma-separated, first choice first. */
  fontFamily: Schema.optionalKey(Schema.String),
  /** CSS pixels. */
  fontSize: Schema.optionalKey(Schema.Number),
  cursorStyle: Schema.optionalKey(TerminalCursorStyle),
  cursorBlink: Schema.optionalKey(Schema.Boolean),
  /** Settings of the other app that Fox has no match for, by their own names. */
  notCarried: Schema.Array(Schema.String),
  /** Themes and included files the settings name but that could not be read. */
  missing: Schema.Array(Schema.String),
});
export type TerminalLook = typeof TerminalLook.Type;
