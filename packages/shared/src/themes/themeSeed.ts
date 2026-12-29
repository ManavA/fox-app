import {
  mixThemeRgbColors,
  parseThemeColor,
  readableTerminalColors,
  readableThemeColorOn,
  themeContrastRatio,
  themeOklchToRgb,
  themeRgbToHexColor,
  type ThemeRgbColor,
} from "../themeColors.ts";
import type {
  ThemeAppearance,
  ThemeColors,
  ThemeDefinition,
  ThemeStates,
  ThemeSyntax,
} from "../themePalettes.ts";

/** The colours a theme is written with. The rest of the interface follows from them. */
export interface ThemeSeed {
  readonly canvas: string;
  readonly sidebar: string;
  /** Cards, menus, code and the composer. */
  readonly panel: string;
  /** Hovered and selected rows. */
  readonly raised: string;
  readonly line: string;
  readonly text: string;
  readonly muted: string;
  readonly accent: string;
  readonly onAccent: string;
  /** The person's own messages; `raised` unless set. */
  readonly message?: string;
  readonly red: string;
  readonly amber: string;
  readonly green: string;
  readonly blue: string;
  /** Diff colours; green and red unless set. */
  readonly added?: string;
  readonly removed?: string;
  readonly terminal: {
    readonly background?: string;
    readonly foreground?: string;
    readonly cursor: string;
    readonly selection: string;
    /** The 16 ANSI colours, black to bright white, separated by spaces. */
    readonly ansi: string;
  };
  readonly code: Readonly<Record<CodeRole, string>>;
}

const CODE_SCOPES = {
  text: ["foreground", "variable.parameter", "embedded"],
  comment: ["comment", "comment.doc", "markup.quote", "markup.strikethrough", "hint", "predictive"],
  punctuation: [
    "punctuation",
    "punctuation.bracket",
    "punctuation.delimiter",
    "punctuation.list_marker",
  ],
  string: [
    "string",
    "string.template",
    "template_string",
    "text.literal",
    "markup.raw",
    "markup.raw.inline",
    "markup.raw.block",
  ],
  escape: ["string.escape", "string.special", "string.regex"],
  number: [
    "number",
    "boolean",
    "constant",
    "constant.css",
    "string.special.symbol",
    "string.plain",
    "plain_value",
    "value",
    "unit",
    "number.unit",
    "color",
    "constant.color",
    "variant",
  ],
  keyword: [
    "keyword",
    "keyword.directive",
    "keyword.control.at-rule",
    "at_keyword",
    "keyword.important",
    "punctuation.special",
    "preproc",
  ],
  operator: ["operator", "keyword.operator"],
  function: [
    "function",
    "function.method",
    "function.builtin",
    "function.special.definition",
    "function.call",
    "function.method.call",
    "method_definition",
    "primary",
    "link_text",
    "link_uri",
    "markup.link.text",
    "markup.link.url",
  ],
  type: [
    "type",
    "type.builtin",
    "type.class",
    "constructor",
    "enum",
    "namespace",
    "class",
    "class_name",
    "selector.class",
    "tag.component",
  ],
  variable: ["variable", "variable.scss", "variable.css"],
  property: [
    "property",
    "property.css",
    "property.definition",
    "property.custom",
    "property.object",
    "property_name",
    "property_identifier",
    "shorthand_property_identifier",
    "shorthand_property_identifier_pattern",
    "variable.member",
  ],
  builtin: [
    "variable.builtin",
    "variable.special",
    "variable.language",
    "this",
    "self",
    "label",
    "decorator",
  ],
  attribute: ["attribute", "attribute.builtin"],
  tag: [
    "tag",
    "tag.css",
    "tag.jsx",
    "tag_name",
    "selector",
    "selector.id",
    "id_name",
    "selector.pseudo",
    "pseudo_class_selector",
    "pseudo_element_selector",

    "markup.list",
    "markup.list.numbered",
    "markup.list.unnumbered",
  ],
  heading: [
    "title",
    "markup.heading",
    "markup.heading.1",
    "markup.heading.2",
    "markup.heading.3",
    "markup.heading.4",
    "markup.heading.5",
    "markup.heading.6",
  ],
} as const;
export type CodeRole = Exclude<keyof typeof CODE_SCOPES, "heading">;

const rgb = (color: string): ThemeRgbColor => themeOklchToRgb(parseThemeColor(color)!.color);

export const themeContrast = (first: string, second: string) =>
  themeContrastRatio(rgb(first), rgb(second));

export const mixThemeColors = (from: string, to: string, amount: number) =>
  themeRgbToHexColor(mixThemeRgbColors(rgb(from), rgb(to), amount));

/** `color` with its lightness moved until it has `contrast` on each surface. */
export function readableOnAll(color: string, surfaces: ReadonlyArray<string>, contrast: number) {
  return [...surfaces]
    .sort((first, second) => themeContrast(color, first) - themeContrast(color, second))
    .reduce((readable, surface) => readableThemeColorOn(readable, surface, contrast), color);
}

const SELECTED_CONTRAST = 1.2;

/** `color` moved towards `text` until it stands apart from each surface. */
function setApart(color: string, surfaces: ReadonlyArray<string>, text: string) {
  let result = color;
  for (
    let amount = 0.02;
    amount < 1 && surfaces.some((surface) => themeContrast(result, surface) < SELECTED_CONTRAST);
    amount += 0.02
  )
    result = mixThemeColors(color, text, amount);
  return result;
}

const terminalColorsOf = (colors: ThemeColors, palette: ReadonlyArray<string>) =>
  readableTerminalColors({
    background: colors.terminalBackground,
    foreground: colors.terminalForeground,
    selection: colors.terminalSelection,
    palette,
  });

function readableWorkspaceColors(colors: ThemeColors): ThemeColors {
  const { canvas, sidebar, surface, surfaceOverlay, accentSurface } = colors;
  const terminal = terminalColorsOf(colors, []);
  const selected = (row: string) => setApart(row, [sidebar, canvas], colors.sidebarForeground);
  const sidebarRowActive = selected(colors.sidebarRowActive);
  const sidebarRowSelected = selected(colors.sidebarRowSelected);
  const surfaces = [canvas, sidebar, surface, surfaceOverlay, accentSurface];
  const sidebarSurfaces = [sidebar, sidebarRowActive, sidebarRowSelected];
  return {
    ...colors,
    sidebarRowActive,
    sidebarRowSelected,
    text: readableOnAll(colors.text, surfaces, 4.5),
    mutedForeground: readableOnAll(colors.mutedForeground, surfaces, 4.5),
    sidebarForeground: readableOnAll(colors.sidebarForeground, sidebarSurfaces, 4.5),
    sidebarMutedForeground: readableOnAll(colors.sidebarMutedForeground, sidebarSurfaces, 4.5),
    toolbarControlForeground: readableOnAll(
      colors.toolbarControlForeground,
      [colors.toolbarControl, colors.toolbarControlHover],
      4.5,
    ),
    input: readableOnAll(colors.input, surfaces, 3),
    focus: readableOnAll(colors.focus, surfaces, 3),
    iconMuted: readableOnAll(colors.iconMuted, surfaces, 3),
    terminalForeground: terminal.foreground,
    terminalSelection: terminal.selection,
  };
}

/** A bundled theme with its interface and terminal text made readable on every side it has. */
export function readableTheme(theme: ThemeDefinition): ThemeDefinition {
  const light = theme.variants?.light;
  const dark = theme.variants?.dark;
  return {
    ...theme,
    colors: readableWorkspaceColors(theme.colors),
    ...(theme.terminalPalette && {
      terminalPalette: Object.fromEntries(
        Object.entries(theme.terminalPalette).map(([mode, palette]) => [
          mode,
          terminalColorsOf(theme.variants?.[mode as ThemeAppearance] ?? theme.colors, palette)
            .palette,
        ]),
      ),
    }),
    ...(theme.variants && {
      variants: {
        ...(light && { light: readableWorkspaceColors(light) }),
        ...(dark && { dark: readableWorkspaceColors(dark) }),
      },
    }),
  };
}

export function seedSyntax(
  code: ThemeSeed["code"],
  states: ThemeStates,
  colors: ThemeColors,
  minContrast = 4.5,
): ThemeSyntax {
  const surfaces = [colors.canvas, colors.surface, colors.codeBackground, colors.accentSurface];
  const resolved = new Map<string, string>();
  const readable = (color: string) => {
    const cached = resolved.get(color);
    if (cached !== undefined) return cached;
    const result = readableOnAll(color, surfaces, minContrast + 0.02);
    resolved.set(color, result);
    return result;
  };
  const palette = { ...code, heading: code.property };
  const used = new Set<string>();
  const main = [
    "string",
    "keyword",
    "function",
    "number",
    "attribute",
    "operator",
    "comment",
    "tag",
    "heading",
  ] as const;
  for (const role of main) {
    const options = [palette[role], code.type, code.builtin, code.property, code.escape, code.text];
    for (const amount of [0, 0.16, 0.32, 0.48]) {
      const color = options
        .map((option) => readable(amount ? mixThemeColors(option, code.text, amount) : option))
        .find((candidate) => !used.has(candidate));
      if (!color) continue;
      palette[role] = color;
      used.add(color);
      break;
    }
  }
  return {
    ...Object.fromEntries(
      (Object.keys(CODE_SCOPES) as Array<keyof typeof CODE_SCOPES>).flatMap((role) =>
        CODE_SCOPES[role].map((scope) => [scope, { color: readable(palette[role]) }]),
      ),
    ),
    "markup.bold": { color: readable(code.property), font_weight: 700 },
    "markup.italic": { color: readable(code.type), font_style: "italic" },
    "diff.plus": { color: readable(states.added) },
    "diff.minus": { color: readable(states.removed) },
  };
}
export function seedColors(seed: ThemeSeed, contrast = 4.5): ThemeColors {
  const { canvas, sidebar, panel, raised, line, accent, terminal } = seed;
  const message = seed.message ?? raised;
  const surfaces = [canvas, sidebar, panel, raised, message];
  const text = readableOnAll(seed.text, surfaces, contrast);
  const muted = readableOnAll(seed.muted, surfaces, contrast);
  const wash = (color: string) => mixThemeColors(canvas, color, 0.14);
  const label = (color: string) =>
    readableOnAll(color, [canvas, sidebar, panel, raised, wash(color)], contrast);
  const quiet = mixThemeColors(canvas, raised, 0.5);
  const terminalBackground = terminal.background ?? canvas;
  return {
    canvas,
    chrome: canvas,
    toolbar: canvas,
    toolbarForeground: text,
    toolbarBorder: line,
    toolbarControl: panel,
    toolbarControlForeground: text,
    toolbarControlHover: raised,
    surface: panel,
    surfaceRaised: panel,
    surfaceOverlay: panel,
    text,
    textMuted: muted,
    border: line,
    input: mixThemeColors(line, seed.text, 0.14),
    focus: accent,
    accent,
    accentForeground: seed.onAccent,
    secondary: quiet,
    secondaryForeground: text,
    muted: quiet,
    mutedForeground: muted,
    placeholder: muted,
    secondaryLabel: muted,
    iconMuted: muted,
    error: seed.red,
    errorForeground: label(seed.red),
    errorSurface: wash(seed.red),
    warning: seed.amber,
    warningForeground: label(seed.amber),
    warningSurface: wash(seed.amber),
    update: accent,
    updateForeground: label(accent),
    updateSurface: wash(accent),
    accentSurface: raised,
    accentSurfaceForeground: text,
    messageSurface: message,
    messageForeground: text,
    messageAction: accent,
    messageActionForeground: seed.onAccent,
    messageActionHover: readableOnAll(
      mixThemeColors(accent, canvas, 0.12),
      [seed.onAccent],
      contrast,
    ),
    codeBackground: panel,
    codeForeground: seed.code.text,
    searchMatchBackground: mixThemeColors(canvas, seed.amber, 0.3),
    searchMatchForeground: readableOnAll(text, [mixThemeColors(canvas, seed.amber, 0.3)], contrast),
    searchMatchActiveBackground: seed.amber,
    searchMatchActiveForeground:
      themeContrast("#000000", seed.amber) > themeContrast("#ffffff", seed.amber)
        ? "#000000"
        : "#ffffff",
    sidebar,
    sidebarForeground: text,
    sidebarMutedForeground: muted,
    sidebarControlSurface: panel,
    sidebarRowHover: mixThemeColors(sidebar, raised, 0.6),
    sidebarRowActive: raised,
    sidebarRowSelected: raised,
    sidebarBorder: line,
    terminalBackground,
    terminalForeground: terminal.foreground ?? seed.text,
    terminalCursor: terminal.cursor,
    terminalSelection: terminal.selection,
    terminalScrollbar: mixThemeColors(terminalBackground, seed.text, 0.2),
    terminalScrollbarHover: mixThemeColors(terminalBackground, seed.text, 0.35),
  };
}

export function seedStates(seed: ThemeSeed, contrast = 4.5): ThemeStates {
  const added = seed.added ?? seed.green;
  const removed = seed.removed ?? seed.red;
  const label = (color: string) =>
    readableOnAll(
      color,
      [seed.canvas, seed.sidebar, seed.panel, seed.raised, mixThemeColors(seed.canvas, color, 0.2)],
      contrast,
    );
  return {
    success: seed.green,
    successForeground: label(seed.green),
    info: seed.blue,
    infoForeground: label(seed.blue),
    added,
    addedForeground: label(added),
    removed,
    removedForeground: label(removed),
  };
}

/** A theme from one seed, or from a light and a dark one. */
export function seedTheme(
  id: string,
  label: string,
  seeds: Readonly<Partial<Record<ThemeAppearance, ThemeSeed>>>,
  contrast?: number,
): ThemeDefinition {
  const modes = (["light", "dark"] as const).filter((mode) => seeds[mode] !== undefined);
  const perMode = <Value>(value: (seed: ThemeSeed) => Value) =>
    Object.fromEntries(modes.map((mode) => [mode, value(seeds[mode]!)])) as Partial<
      Record<ThemeAppearance, Value>
    >;
  const [appearance, other] = modes;
  const states = perMode((seed) => seedStates(seed, contrast));
  const colors = perMode((seed) => seedColors(seed, contrast));
  return {
    id,
    label,
    appearance: appearance!,
    colors: colors[appearance!]!,
    ...(other ? { variants: { [other]: colors[other]! } } : {}),
    states,
    syntax: Object.fromEntries(
      modes.map((mode) => [
        mode,
        seedSyntax(seeds[mode]!.code, states[mode]!, colors[mode]!, contrast),
      ]),
    ),
    terminalPalette: perMode((seed) => seed.terminal.ansi.split(" ")),
  };
}
