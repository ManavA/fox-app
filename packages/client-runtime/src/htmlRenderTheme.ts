import type { HtmlRenderTheme } from "@t3tools/shared/htmlRender";

export const HTML_RENDER_THEME_SETTLE_MS = 300;

export function htmlRenderPaletteKey(theme: HtmlRenderTheme): string {
  return JSON.stringify([
    theme.appearance,
    Object.entries(theme.variables).filter(
      ([name]) => name !== "--radius" && !name.startsWith("--font-"),
    ),
  ]);
}
