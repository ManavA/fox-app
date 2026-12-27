import { describe, expect, it } from "vite-plus/test";

import { codeScopeRole, readablePalette } from "./codeThemes";

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((start) => {
    const value = Number.parseInt(hex.slice(start, start + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(left: string, right: string): number {
  const [dark, light] = [luminance(left), luminance(right)].sort((a, b) => a - b) as [
    number,
    number,
  ];
  return (light + 0.05) / (dark + 0.05);
}

// The plain code surface and the hardest one: a changed word on a changed line.
const SURFACES = {
  light: ["#fcfcfc", "#f8d3d4"],
  dark: ["#0e0e0e", "#4a1c20", "#12402c"],
} as const;

describe("code themes", () => {
  it.each(
    (["fox", "github", "one", "catppuccin"] as const).flatMap((theme) =>
      (["light", "dark"] as const).map((appearance) => ({ theme, appearance })),
    ),
  )("$theme reads at 4.5:1 on every $appearance code surface", ({ theme, appearance }) => {
    for (const [role, color] of Object.entries(readablePalette(theme, appearance))) {
      for (const surface of SURFACES[appearance]) {
        expect(contrast(color, surface), `${role} ${color} on ${surface}`).toBeGreaterThanOrEqual(
          4.5,
        );
      }
    }
  });

  it("gives Fox's main kinds of token a colour each", () => {
    for (const appearance of ["light", "dark"] as const) {
      const palette = readablePalette("fox", appearance);
      const main = [
        palette.text,
        palette.comment,
        palette.string,
        palette.number,
        palette.keyword,
        palette.function,
        palette.type,
        palette.property,
      ];
      expect(new Set(main).size).toBe(main.length);
    }
  });

  it.each([
    ["comment.doc", "comment"],
    ["string.escape", "escape"],
    ["variable.member", "property"],
    ["variable", "variable"],
    ["function.method.call", "function"],
    ["type.builtin", "type"],
    ["keyword.operator", "operator"],
  ])("maps %s to %s", (scope, role) => expect(codeScopeRole(scope)).toBe(role));
});
