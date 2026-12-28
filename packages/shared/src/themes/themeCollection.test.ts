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
  BASIC_THEME_ID,
  BUILT_IN_THEME_IDS,
  COLLECTION_THEME_IDS,
  getThemeColorsForAppearance,
  type ThemeAppearance,
  type ThemeColors,
  type ThemeDefinition,
  type ThemeStates,
} from "../themePalettes.ts";
import { APP_THEMES, THEME_GROUPS } from "./themeCollection.ts";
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
  it("has every reserved id once, with Basic first", () => {
    expect(APP_THEMES.map(({ id }) => id).toSorted()).toEqual(
      [...COLLECTION_THEME_IDS, ...BUILT_IN_THEME_IDS].toSorted(),
    );
    expect(APP_THEMES[0]?.id).toBe(BASIC_THEME_ID);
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

describe("published themes keep their own colours", () => {
  const missed = (pairs: ReadonlyArray<Pair>, limit: number) => [
    ...new Set(
      pairs
        .filter(([, color, surface]) => themeContrast(color, surface) < limit)
        .map(([, color]) => color),
    ),
  ];

  it("lists the terminal and code colours, marks and buttons under the limits of our own", () => {
    const exceptions = Object.fromEntries(
      THEME_GROUPS.classics.flatMap(sidesOf).map((side) => [
        side.name,
        Object.entries({
          marks: missed(marks(side), 3),
          buttons: missed(buttons(side), 4.5),
          code: missed(code(side), 4.5),
          terminal: missed(terminal(side, false), 4.5),
        })
          .filter(([, colors]) => colors.length > 0)
          .map(([kind, colors]) => `${kind}: ${colors.join(" ")}`),
      ]),
    );
    expect(exceptions).toMatchInlineSnapshot(`
      {
        "fox-catppuccin dark": [],
        "fox-catppuccin light": [
          "marks: #df8e1d #40a02b",
          "code: #7c7f93 #40a02b #ea76cb #fe640b #04a5e5 #df8e1d #7287fd",
          "terminal: #40a02b #df8e1d #1e66f5 #ea76cb #179299 #de293e #49af3d #eea02d #456eff #fe85d8 #2d9fa8",
        ],
        "fox-dracula dark": [
          "code: #6272a4 #ff5555",
        ],
        "fox-gruvbox dark": [
          "code: #928374 #fb4934",
          "terminal: #cc241d #458588 #b16286 #fb4934",
        ],
        "fox-gruvbox light": [
          "code: #928374 #79740e #b57614",
          "terminal: #fbf1c7 #98971a #d79921 #458588 #b16286 #689d6a #79740e #b57614 #427b58",
        ],
        "fox-kanagawa dark": [
          "code: #727169 #957fb8",
          "terminal: #c34043 #e82424",
        ],
        "fox-kanagawa light": [
          "code: #8a8980 #4e8ca2 #6f894e #836f4a #b35b79 #597b75 #77713f #c84053",
          "terminal: #c84053 #6f894e #77713f #b35b79 #597b75 #d7474b #6e915f #836f4a #6693bf #5e857a",
        ],
        "fox-nord dark": [
          "marks: #bf616a",
          "code: #616e88 #b48ead #81a1c1 #d08770 #bf616a",
          "terminal: #bf616a #b48ead",
        ],
        "fox-one dark": [
          "code: #5c6370 #c678dd #e06c75",
          "terminal: #e06c75 #be5046",
        ],
        "fox-one light": [
          "buttons: #ffffff",
          "code: #a0a1a7 #50a14f #0184bc #4078f2 #c18401 #e45649",
          "terminal: #e45649 #50a14f #c18401 #4078f2 #0184bc",
        ],
        "fox-rose-pine dark": [
          "code: #6e6a86 #31748f",
          "terminal: #31748f",
        ],
        "fox-rose-pine light": [
          "marks: #ea9d34",
          "buttons: #ffffff",
          "code: #9893a5 #797593 #ea9d34 #d7827e #56949f #907aa9 #b4637a",
          "terminal: #f2e9e1 #b4637a #ea9d34 #56949f #907aa9 #d7827e",
        ],
        "fox-solarized dark": [
          "marks: #dc322f",
          "code: #839496 #586e75 #2aa198 #cb4b16 #d33682 #859900 #268bd2 #b58900 #dc322f",
          "terminal: #dc322f #268bd2 #d33682 #cb4b16 #586e75 #657b83 #6c71c4",
        ],
        "fox-solarized light": [
          "marks: #b58900 #859900",
          "buttons: #ffffff",
          "code: #657b83 #93a1a1 #2aa198 #cb4b16 #d33682 #859900 #268bd2 #b58900 #dc322f",
          "terminal: #657b83 #dc322f #859900 #b58900 #268bd2 #d33682 #2aa198 #cb4b16 #839496 #6c71c4 #93a1a1",
        ],
        "fox-tokyo-night dark": [
          "code: #565f89",
        ],
        "fox-tokyo-night light": [
          "buttons: #ffffff",
          "code: #848cb5 #587539 #9854f1 #b15c00 #2e7de9 #188092 #f52a65 #8c6c3e",
          "terminal: #b4b5b9 #f52a65 #587539 #8c6c3e #2e7de9 #9854f1 #007197 #ff4774 #5c8524 #a27629 #358aff #a463ff #007ea8",
        ],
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
