import { useSyncExternalStore } from "react";
import { getAppliedThemeSyntax, getCodeTheme, subscribeToThemeSyntax } from "../themePalette";
import { getResolvedOrResolveTheme, registerCustomTheme, type DiffsTheme } from "@pierre/diffs";
import type { CodeTheme } from "@t3tools/contracts/settings";

import { READABLE_LIGHT_THEME_NAME, readableCodeColor } from "./readableSyntaxTheme";

type Appearance = "light" | "dark";

/** One colour per kind of token. Plain names keep the text colour, so the others stand out. */
interface CodePalette {
  readonly text: string;
  readonly comment: string;
  readonly punctuation: string;
  readonly string: string;
  readonly escape: string;
  readonly number: string;
  readonly keyword: string;
  readonly operator: string;
  readonly function: string;
  readonly type: string;
  readonly variable: string;
  readonly property: string;
  readonly builtin: string;
  readonly attribute: string;
  readonly tag: string;
  readonly added: string;
  readonly removed: string;
}

const PALETTES: Record<Exclude<CodeTheme, "pierre">, Record<Appearance, CodePalette>> = {
  fox: {
    dark: {
      text: "#e8e8ea",
      comment: "#8f97a3",
      punctuation: "#a9afb9",
      string: "#93d68b",
      escape: "#e9c46a",
      number: "#f5b36c",
      keyword: "#ff7fb0",
      operator: "#c3c9d4",
      function: "#7fb8ff",
      type: "#5fd6cf",
      variable: "#e8e8ea",
      property: "#c9b6ff",
      builtin: "#ff9f87",
      attribute: "#e9c46a",
      tag: "#ff7fb0",
      added: "#7ddf95",
      removed: "#ff8b8b",
    },
    light: {
      text: "#1f2328",
      comment: "#5d6673",
      punctuation: "#4d5663",
      string: "#13692f",
      escape: "#7d5a00",
      number: "#964500",
      keyword: "#b0135d",
      operator: "#444d59",
      function: "#1b50cf",
      type: "#0b6970",
      variable: "#1f2328",
      property: "#6534c2",
      builtin: "#a8350c",
      attribute: "#7d5a00",
      tag: "#b0135d",
      added: "#13692f",
      removed: "#b3202c",
    },
  },
  github: {
    dark: {
      text: "#e6edf3",
      comment: "#8b949e",
      punctuation: "#e6edf3",
      string: "#a5d6ff",
      escape: "#79c0ff",
      number: "#79c0ff",
      keyword: "#ff7b72",
      operator: "#79c0ff",
      function: "#d2a8ff",
      type: "#ffa657",
      variable: "#e6edf3",
      property: "#79c0ff",
      builtin: "#79c0ff",
      attribute: "#79c0ff",
      tag: "#7ee787",
      added: "#7ee787",
      removed: "#ffa198",
    },
    light: {
      text: "#1f2328",
      comment: "#59636e",
      punctuation: "#1f2328",
      string: "#0a3069",
      escape: "#0550ae",
      number: "#0550ae",
      keyword: "#cf222e",
      operator: "#0550ae",
      function: "#6639ba",
      type: "#953800",
      variable: "#1f2328",
      property: "#0550ae",
      builtin: "#0550ae",
      attribute: "#0550ae",
      tag: "#116329",
      added: "#116329",
      removed: "#82071e",
    },
  },
  one: {
    dark: {
      text: "#abb2bf",
      comment: "#7f848e",
      punctuation: "#abb2bf",
      string: "#98c379",
      escape: "#56b6c2",
      number: "#d19a66",
      keyword: "#c678dd",
      operator: "#56b6c2",
      function: "#61afef",
      type: "#e5c07b",
      variable: "#e06c75",
      property: "#e06c75",
      builtin: "#e5c07b",
      attribute: "#d19a66",
      tag: "#e06c75",
      added: "#98c379",
      removed: "#e06c75",
    },
    light: {
      text: "#383a42",
      comment: "#a0a1a7",
      punctuation: "#383a42",
      string: "#50a14f",
      escape: "#0184bc",
      number: "#986801",
      keyword: "#a626a4",
      operator: "#0184bc",
      function: "#4078f2",
      type: "#c18401",
      variable: "#e45649",
      property: "#e45649",
      builtin: "#c18401",
      attribute: "#986801",
      tag: "#e45649",
      added: "#50a14f",
      removed: "#e45649",
    },
  },
  catppuccin: {
    dark: {
      text: "#cdd6f4",
      comment: "#9399b2",
      punctuation: "#9399b2",
      string: "#a6e3a1",
      escape: "#f5c2e7",
      number: "#fab387",
      keyword: "#cba6f7",
      operator: "#89dceb",
      function: "#89b4fa",
      type: "#f9e2af",
      variable: "#cdd6f4",
      property: "#b4befe",
      builtin: "#f38ba8",
      attribute: "#f9e2af",
      tag: "#89b4fa",
      added: "#a6e3a1",
      removed: "#f38ba8",
    },
    light: {
      text: "#4c4f69",
      comment: "#7c7f93",
      punctuation: "#7c7f93",
      string: "#40a02b",
      escape: "#ea76cb",
      number: "#fe640b",
      keyword: "#8839ef",
      operator: "#04a5e5",
      function: "#1e66f5",
      type: "#df8e1d",
      variable: "#4c4f69",
      property: "#7287fd",
      builtin: "#d20f39",
      attribute: "#df8e1d",
      tag: "#1e66f5",
      added: "#40a02b",
      removed: "#d20f39",
    },
  },
};

type Role = keyof CodePalette | "heading";
const PALETTE_SCOPES = {
  text: "foreground",
  comment: "comment",
  punctuation: "punctuation",
  string: "string",
  escape: "string.escape",
  number: "number",
  keyword: "keyword",
  operator: "operator",
  function: "function",
  type: "type",
  variable: "variable",
  property: "property",
  builtin: "variable.builtin",
  attribute: "attribute",
  tag: "tag",
  heading: "markup.heading",
  added: "diff.plus",
  removed: "diff.minus",
} satisfies Record<Role, string>;

const paletteVariants = new Map<string, Record<Role, string>>();

export function useCodePalette(appearance: Appearance) {
  const theme = useSyncExternalStore(subscribeToThemeSyntax, getCodeTheme);
  const syntax = useSyncExternalStore(subscribeToThemeSyntax, () =>
    theme === "fox" ? getAppliedThemeSyntax(appearance) : undefined,
  );
  const key = `${theme}:${appearance}`;
  let palette = paletteVariants.get(key);
  if (!palette) {
    palette = readablePalette(theme === "pierre" ? "fox" : theme, appearance);
    paletteVariants.set(key, palette);
  }
  const colors = syntax
    ? (Object.fromEntries(
        Object.entries(PALETTE_SCOPES).map(([role, scope]) => [
          role,
          syntax[scope]?.color ?? palette[role as Role],
        ]),
      ) as Record<Role, string>)
    : palette;
  const shellOperator =
    colors.operator === colors.attribute || colors.operator === colors.type
      ? palette.punctuation
      : colors.operator;
  const shellVariable =
    [colors.property, colors.function, palette.keyword].find(
      (color) => ![colors.text, colors.attribute, colors.type, shellOperator].includes(color),
    ) ?? palette.property;
  return {
    ...colors,
    shellOperator,
    shellVariable,
    flag: colors.attribute,
    path: colors.type,
    subcommand: colors.keyword,
    redirect: colors.operator,
    value: colors.text,
    expansion: colors.variable,
    substitution: colors.escape,
  };
}

// The highlighter's own scope names, most specific first.
const SCOPE_ROLES: ReadonlyArray<readonly [pattern: RegExp, role: Role]> = [
  [/^(?:comment|markup\.(?:quote|strikethrough)|hint|predictive)/, "comment"],
  [/^string\.(?:escape|special|regex)/, "escape"],
  [/^(?:string\.plain|plain_value|value|number|unit|boolean|constant|variant|color)/, "number"],
  [/^(?:string|template_string|text\.literal|markup\.raw)/, "string"],
  [/^(?:keyword\.operator|operator)/, "operator"],
  [/^(?:keyword|preproc|at_keyword|punctuation\.special)/, "keyword"],
  [/^punctuation/, "punctuation"],
  [/^(?:function|method_definition|primary|link_text|markup\.link)/, "function"],
  [/^(?:type|constructor|enum|namespace|class|selector\.class|tag\.component)/, "type"],
  [/^(?:variable\.(?:builtin|special|language)|this|self|label|decorator)/, "builtin"],
  [/^variable\.member/, "property"],
  [/^(?:variable|embedded)/, "variable"],
  [/^(?:property|shorthand_property)/, "property"],
  [/^attribute/, "attribute"],
  [/^markup\.bold/, "property"],
  [/^markup\.italic/, "type"],
  [/^(?:title|markup\.heading)/, "heading"],
  [/^(?:tag|selector|markup\.list|id_name|pseudo_)/, "tag"],
  [/^diff\.plus/, "added"],
  [/^diff\.minus/, "removed"],
];

export function codeScopeRole(scope: string): Role {
  return SCOPE_ROLES.find(([pattern]) => pattern.test(scope))?.[1] ?? "text";
}

export function codeThemeName(theme: CodeTheme, appearance: Appearance): string {
  if (theme !== "pierre") return `fox-code-${theme}-${appearance}`;
  return appearance === "light" ? READABLE_LIGHT_THEME_NAME : "pierre-dark";
}

/** The palette with every colour readable on that appearance's code surfaces. */
export function readablePalette(
  theme: Exclude<CodeTheme, "pierre">,
  appearance: Appearance,
): Record<Role, string> {
  return Object.fromEntries(
    Object.entries({
      ...PALETTES[theme][appearance],
      heading: PALETTES[theme][appearance].property,
    }).map(([role, color]) => [role, readableCodeColor(color, appearance)]),
  ) as Record<Role, string>;
}

export const CODE_THEME_NAMES: Record<CodeTheme, string> = {
  fox: "Fox",
  github: "GitHub",
  one: "One",
  catppuccin: "Catppuccin",
  pierre: "Pierre",
};

type CodePreviewRole = "text" | "comment" | "string" | "number" | "keyword" | "function";

const PIERRE_PREVIEW: Record<Appearance, Record<CodePreviewRole, string>> = {
  dark: {
    text: "#fafafa",
    comment: "#737373",
    string: "#5ecc71",
    number: "#68cdf2",
    keyword: "#ff678d",
    function: "#9d6afb",
  },
  light: {
    text: "#0a0a0a",
    comment: "#737373",
    string: "#199f43",
    number: "#1ca1c7",
    keyword: "#d32a61",
    function: "#693acf",
  },
};

/** The main colours of a code theme, for a small drawing of it. */
export const codePreviewColors = (
  theme: CodeTheme,
  appearance: Appearance,
): Record<CodePreviewRole, string> =>
  theme === "pierre" ? PIERRE_PREVIEW[appearance] : readablePalette(theme, appearance);

type ZedTheme = NonNullable<DiffsTheme["zed"]>;

function withPalette(base: ZedTheme, name: string, palette: Record<Role, string>): ZedTheme {
  const syntax = Object.fromEntries(
    Object.entries(base.style.syntax ?? {}).map(([scope, style]) => [
      scope,
      { ...(typeof style === "string" ? {} : style), color: palette[codeScopeRole(scope)] },
    ]),
  );
  return { ...base, name, style: { ...base.style, "editor.foreground": palette.text, syntax } };
}

for (const theme of Object.keys(PALETTES) as Array<keyof typeof PALETTES>) {
  for (const appearance of ["light", "dark"] as const) {
    const name = codeThemeName(theme, appearance);
    registerCustomTheme(
      name,
      async () => {
        const base = await getResolvedOrResolveTheme(`pierre-${appearance}`, "highlights");
        if (!base.zed) throw new Error(`pierre-${appearance} has no Highlights palette`);
        return withPalette(base.zed, name, readablePalette(theme, appearance));
      },
      "zed",
    );
  }
}
