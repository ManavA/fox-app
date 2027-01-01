import {
  type Color,
  formatHex,
  parse,
  differenceCiede2000,
  filterDeficiencyDeuter,
  filterDeficiencyProt,
  filterDeficiencyTrit,
} from "culori";
import { describe, expect, it } from "vite-plus/test";

import {
  FOX_THEME_ID,
  BUILT_IN_THEME_IDS,
  COLLECTION_THEME_IDS,
  getThemeColorsForAppearance,
  type ThemeAppearance,
  type ThemeColors,
  type ThemeDefinition,
  type ThemeStates,
} from "../themePalettes.ts";
import { readableTerminalColors } from "../themeColors.ts";
import { APP_THEMES, STOCK_TERMINAL_PALETTES, THEME_GROUPS } from "./themeCollection.ts";
import { themeContrast } from "./themeSeed.ts";

const OWN = [
  ...THEME_GROUPS.fox,
  ...THEME_GROUPS.vivid,
  ...THEME_GROUPS.terminal,
  ...THEME_GROUPS.accessible,
];

interface Side {
  readonly name: string;
  readonly mode: ThemeAppearance;
  readonly colors: ThemeColors;
  readonly states: ThemeStates;
  readonly code: ReadonlyArray<readonly [string, string]>;
  readonly ansi: ReadonlyArray<string>;
}

const sidesOf = (theme: ThemeDefinition): ReadonlyArray<Side> =>
  (["light", "dark"] as const).flatMap((mode) => {
    const colors = getThemeColorsForAppearance(theme, mode);
    const states = theme.states?.[mode];
    if (!colors || !states) return [];
    return [
      {
        name: `${theme.id} ${mode}`,
        mode,
        colors,
        states,
        code: Object.entries(theme.syntax?.[mode] ?? {}).flatMap(([scope, { color }]) =>
          color ? [[scope, color] as const] : [],
        ),
        ansi: theme.terminalPalette?.[mode] ?? [],
      },
    ];
  });

type Pair = readonly [name: string, color: string, surface: string];

const interfaceText = ({ colors, states }: Side): Pair[] => {
  const surfaces = [
    colors.canvas,
    colors.surface,
    colors.sidebar,
    colors.accentSurface,
    colors.messageSurface,
  ];
  const onEach = (name: string, color: string): Pair[] =>
    surfaces.map((surface) => [name, color, surface]);
  return [
    ...onEach("text", colors.text),
    ...onEach("mutedForeground", colors.mutedForeground),
    ...onEach("sidebarMutedForeground", colors.sidebarMutedForeground),
    ["errorForeground", colors.errorForeground, colors.errorSurface],
    ["warningForeground", colors.warningForeground, colors.warningSurface],
    ["updateForeground", colors.updateForeground, colors.updateSurface],
    ["searchMatchForeground", colors.searchMatchForeground, colors.searchMatchBackground],
    [
      "searchMatchActiveForeground",
      colors.searchMatchActiveForeground,
      colors.searchMatchActiveBackground,
    ],
    ...[colors.canvas, colors.surface].flatMap((surface): Pair[] => [
      ["errorForeground", colors.errorForeground, surface],
      ["warningForeground", colors.warningForeground, surface],
      ["successForeground", states.successForeground, surface],
      ["infoForeground", states.infoForeground, surface],
      ["addedForeground", states.addedForeground, surface],
      ["removedForeground", states.removedForeground, surface],
    ]),
  ];
};
const buttons = ({ colors }: Side): Pair[] => [
  ["accentForeground", colors.accentForeground, colors.accent],
  ["messageActionForeground", colors.messageActionForeground, colors.messageActionHover],
];
const marks = ({ colors, states }: Side): Pair[] =>
  [colors.canvas, colors.surface].flatMap((surface): Pair[] => [
    ["accent", colors.accent, surface],
    ["error", colors.error, surface],
    ["warning", colors.warning, surface],
    ["success", states.success, surface],
    ["info", states.info, surface],
    ["added", states.added, surface],
    ["removed", states.removed, surface],
  ]);
const code = ({ colors, code }: Side): Pair[] =>
  code.map(([scope, color]) => [scope, color, colors.codeBackground]);

const ANSI_NAMES = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"].flatMap(
  (name) => [name],
);
/** Black on dark, and white on light, are backgrounds by convention; bright black is dim text. */
const terminal = ({ colors, ansi, mode }: Side, dim: boolean): Pair[] => {
  const background = mode === "dark" ? [0] : [7, 15];
  return [
    ...(dim ? [] : [["terminalForeground", colors.terminalForeground] as const]),
    ...ansi.flatMap((color, index) =>
      background.includes(index) || (index === 8) !== dim
        ? []
        : [[`${index > 7 ? "bright " : ""}${ANSI_NAMES[index % 8]}`, color] as const],
    ),
  ].map(([name, color]) => [name, color, colors.terminalBackground]);
};

const misses = (pairs: ReadonlyArray<Pair>, limit: number) => [
  ...new Set(
    pairs
      .filter(([, color, surface]) => themeContrast(color, surface) < limit)
      .map(([name]) => name),
  ),
];

describe("the theme collection", () => {
  it("has every reserved id once, with Fox first", () => {
    expect(APP_THEMES.map(({ id }) => id).toSorted()).toEqual(
      [...COLLECTION_THEME_IDS, ...BUILT_IN_THEME_IDS].toSorted(),
    );
    expect(APP_THEMES[0]?.id).toBe(FOX_THEME_ID);
  });

  it("gives every own and published theme 16 terminal colours for each of its sides", () => {
    for (const theme of [...OWN, ...THEME_GROUPS.classics]) {
      for (const side of sidesOf(theme)) {
        expect(side.ansi, side.name).toHaveLength(16);
        for (const color of side.ansi) expect(color).toMatch(/^#[0-9a-f]{6}$/);
      }
    }
  });
});

it("keeps workspace text, outlines and state marks readable in every bundled theme", () => {
  const failures: string[] = [];
  for (const theme of APP_THEMES) {
    for (const mode of ["light", "dark"] as const) {
      const colors = getThemeColorsForAppearance(theme, mode);
      if (!colors) continue;
      const { canvas, sidebar, surface, surfaceOverlay, accentSurface } = colors;
      const sides = [canvas, sidebar, surface, surfaceOverlay, accentSurface];
      for (const [role, backgrounds, limit] of [
        ["text", sides, 4.5],
        ["mutedForeground", sides, 4.5],
        ["sidebarForeground", [sidebar, colors.sidebarRowSelected], 4.5],
        ["sidebarMutedForeground", [sidebar, colors.sidebarRowSelected], 4.5],
        ["toolbarControlForeground", [colors.toolbarControl, colors.toolbarControlHover], 4.5],
        ["input", sides, 3],
        ["focus", sides, 3],
        ["iconMuted", sides, 3],
      ] as const) {
        const lowest = Math.min(
          ...backgrounds.map((surface) => themeContrast(colors[role], surface)),
        );
        if (lowest < limit) failures.push(`${theme.id} ${mode}: ${role} ${lowest.toFixed(2)}`);
      }
    }
  }
  expect(failures.join("\n")).toBe("");
});

it("keeps terminal text readable in every bundled theme, light and dark", () => {
  const sides = APP_THEMES.flatMap((theme) =>
    (["light", "dark"] as const).flatMap((mode) => {
      const colors = getThemeColorsForAppearance(theme, mode);
      if (!colors) return [];
      return [
        {
          name: `${theme.id} ${mode}`,
          ...readableTerminalColors({
            background: colors.terminalBackground,
            foreground: colors.terminalForeground,
            selection: colors.terminalSelection,
            palette: STOCK_TERMINAL_PALETTES[mode],
          }),
          // A theme with its own colours is stored readable; the others take the stock ones.
          foreground: colors.terminalForeground,
          selection: colors.terminalSelection,
          ...(theme.terminalPalette?.[mode] && { palette: theme.terminalPalette[mode] }),
        },
      ];
    }),
  );
  expect(sides.length).toBeGreaterThan(40);
  const failures = sides.flatMap(({ name, background, foreground, selection, palette }) => [
    ...[foreground, ...palette].flatMap((color, index) =>
      [background, selection].flatMap((surface) => {
        const contrast = themeContrast(color, surface);
        const what = `${index === 0 ? "text" : `colour ${index - 1}`} on ${surface}`;
        return contrast < 4.5 ? [`${name}: ${what} ${contrast.toFixed(2)}`] : [];
      }),
    ),
    ...(themeContrast(selection, background) < 1.1 ? [`${name}: selection cannot be seen`] : []),
  ]);
  expect(failures).toEqual([]);
});

it("sets the selected chat, tab and pane apart in every bundled theme", () => {
  const failures = APP_THEMES.flatMap((theme) =>
    (["light", "dark"] as const).flatMap((mode) => {
      const colors = getThemeColorsForAppearance(theme, mode);
      if (!colors) return [];
      return (["sidebarRowActive", "sidebarRowSelected"] as const).flatMap((row) =>
        (["sidebar", "canvas"] as const).flatMap((surface) => {
          const contrast = themeContrast(colors[row], colors[surface]);
          return contrast < 1.19
            ? [`${theme.id} ${mode} ${row} on ${surface}: ${contrast.toFixed(2)}`]
            : [];
        }),
      );
    }),
  );
  expect(failures).toEqual([]);
});

it("distinguishes the main syntax scopes on each themed chat and code surface", () => {
  const mainScopes = [
    "tag",
    "attribute",
    "string",
    "keyword",
    "function",
    "number",
    "comment",
    "operator",
    "markup.heading",
  ];
  for (const side of APP_THEMES.flatMap(sidesOf)) {
    if (!side.code.length) continue;
    const colors = new Map(side.code);
    const main = mainScopes.map((scope) => {
      const color = colors.get(scope);
      expect(color, `${side.name} ${scope}`).toBeDefined();
      return color;
    });
    expect(new Set(main).size, side.name).toBe(main.length);
    for (const [scope, color] of side.code) {
      for (const surface of [side.colors.canvas, side.colors.surface, side.colors.codeBackground]) {
        expect(themeContrast(color, surface), `${side.name} ${scope}`).toBeGreaterThanOrEqual(
          scope.startsWith("comment") ? 3 : 4.5,
        );
      }
    }
  }
});

describe("contrast", () => {
  const cases = OWN.flatMap(sidesOf).map((side) => [side.name, side] as const);

  it.each(cases)("%s reads well everywhere", (name, side) => {
    const text = name.startsWith("fox-high-contrast") ? 7 : 4.5;
    expect({
      interfaceText: misses(interfaceText(side), text),
      buttons: misses(buttons(side), text),
      marks: misses(marks(side), 3),
      code: misses(code(side), text),
      terminal: misses(terminal(side, false), text),
      dimTerminal: misses(terminal(side, true), 3),
    }).toEqual({
      interfaceText: [],
      buttons: [],
      marks: [],
      code: [],
      terminal: [],
      dimTerminal: [],
    });
  });

  it.each(THEME_GROUPS.classics.flatMap(sidesOf).map((side) => [side.name, side] as const))(
    "%s has readable interface text",
    (_name, side) => {
      expect(misses(interfaceText(side), 4.5)).toEqual([]);
    },
  );
});

it("keeps the comments of Solarized grey", () => {
  const solarized = Object.values(THEME_GROUPS)
    .flat()
    .find(({ id }) => id === "fox-solarized")!;
  const [red, green, blue] = [1, 3, 5].map((at) =>
    Number.parseInt(solarized.syntax!.light!.comment!.color!.slice(at, at + 2), 16),
  );
  expect(Math.max(red!, green!, blue!) - Math.min(red!, green!, blue!)).toBeLessThan(40);
});

describe("published themes keep their own colours outside the terminal", () => {
  const missed = (pairs: ReadonlyArray<Pair>, limit: number) => [
    ...new Set(
      pairs
        .filter(([, color, surface]) => themeContrast(color, surface) < limit)
        .map(([, color]) => color),
    ),
  ];

  it("lists the code colours, marks and buttons under the limits of our own", () => {
    const exceptions = Object.fromEntries(
      THEME_GROUPS.classics.flatMap(sidesOf).map((side) => [
        side.name,
        Object.entries({
          marks: missed(marks(side), 3),
          buttons: missed(buttons(side), 4.5),
          code: missed(code(side), 4.5),
        })
          .filter(([, colors]) => colors.length > 0)
          .map(([kind, colors]) => `${kind}: ${colors.join(" ")}`),
      ]),
    );
    expect(exceptions).toMatchInlineSnapshot(`
      {
        "fox-ayu dark": [],
        "fox-ayu light": [
          "marks: #f29718 #6cbf43 #22a4e6",
        ],
        "fox-catppuccin dark": [],
        "fox-catppuccin light": [
          "marks: #df8e1d #40a02b",
        ],
        "fox-dracula dark": [],
        "fox-everforest dark": [],
        "fox-everforest light": [
          "marks: #dfa000 #8da101 #f85552",
        ],
        "fox-gruvbox dark": [],
        "fox-gruvbox light": [],
        "fox-kanagawa dark": [],
        "fox-kanagawa light": [],
        "fox-nord dark": [
          "marks: #bf616a",
        ],
        "fox-one dark": [],
        "fox-one light": [],
        "fox-rose-pine dark": [],
        "fox-rose-pine light": [
          "marks: #ea9d34",
        ],
        "fox-solarized dark": [
          "marks: #dc322f",
        ],
        "fox-solarized light": [
          "marks: #b58900 #859900",
        ],
        "fox-tokyo-night dark": [],
        "fox-tokyo-night light": [],
        "fox-vesper dark": [],
      }
    `);
  });

  it("lists the text of T3 Code's themes under 4.5:1", () => {
    const exceptions = THEME_GROUPS["t3-code"].flatMap((theme) =>
      (["light", "dark"] as const).flatMap((mode) => {
        const colors = getThemeColorsForAppearance(theme, mode)!;
        return (["text", "mutedForeground", "sidebarMutedForeground"] as const).flatMap((role) => {
          const surface = role === "sidebarMutedForeground" ? colors.sidebar : colors.canvas;
          const contrast = themeContrast(colors[role], surface);
          return contrast < 4.5 ? [`${theme.id} ${mode} ${role}: ${contrast.toFixed(1)}`] : [];
        });
      }),
    );
    expect(exceptions).toMatchInlineSnapshot(`[]`);
  });
});

// CIEDE2000: 2 is just visible side by side, 10 is seen at a glance. 20 leaves room for small text.
const CLEARLY_DIFFERENT = 20;
const seenThrough = (filter: (color: Color) => Color | undefined) => (color: string) =>
  formatHex(filter(parse(color)!)!);
const VISION: Record<string, (color: string) => string> = {
  "full colour vision": (color) => color,
  protanopia: seenThrough(filterDeficiencyProt(1)),
  deuteranopia: seenThrough(filterDeficiencyDeuter(1)),
  tritanopia: seenThrough(filterDeficiencyTrit(1)),
};

describe("colour-blind safe themes", () => {
  const difference = differenceCiede2000();
  const cases = [THEME_GROUPS.accessible[0]!, THEME_GROUPS.accessible[1]!]
    .flatMap(sidesOf)
    .flatMap((side) => Object.keys(VISION).map((vision) => [side.name, vision, side] as const));

  it.each(cases)(
    "%s keeps its signals apart with %s",
    (_name, vision, { colors, states, ansi }) => {
      const seen = VISION[vision]!;
      const close = Object.entries({
        "added and removed": [states.added, states.removed],
        "added and removed text": [states.addedForeground, states.removedForeground],
        "success and error": [states.success, colors.error],
        "success and error text": [states.successForeground, colors.errorForeground],
        "success and warning": [states.success, colors.warning],
        "error and warning": [colors.error, colors.warning],
        "terminal red and green": [ansi[1]!, ansi[2]!],
        "terminal bright red and green": [ansi[9]!, ansi[10]!],
      }).flatMap(([name, [first, second]]) => {
        const distance = difference(seen(first!), seen(second!));
        return distance < CLEARLY_DIFFERENT ? [`${name}: ${distance.toFixed(1)}`] : [];
      });
      expect(close).toEqual([]);
    },
  );
});
