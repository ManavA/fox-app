import {
  mixThemeRgbColors,
  themeContrastRatio,
  type ThemeRgbColor,
} from "@t3tools/shared/themeColors";
import { page } from "vite-plus/test/browser";

export interface Picture {
  readonly pixels: ImageData;
  readonly base64: string;
}

const canvas = document.createElement("canvas");
canvas.width = canvas.height = 1;
const swatch = canvas.getContext("2d", { willReadFrequently: true })!;
const parsed = new Map<string, { color: ThemeRgbColor; alpha: number } | null>();

const rgbOf = (data: ArrayLike<number>, at = 0): ThemeRgbColor => ({
  r: data[at]!,
  g: data[at + 1]!,
  b: data[at + 2]!,
});

function paintOf(css: string) {
  const known = parsed.get(css);
  if (known !== undefined) return known;
  let result: { color: ThemeRgbColor; alpha: number } | null = null;
  if (css !== "none" && !css.startsWith("url(")) {
    swatch.clearRect(0, 0, 1, 1);
    swatch.fillStyle = "#000";
    swatch.fillStyle = css;
    swatch.fillRect(0, 0, 1, 1);
    const { data } = swatch.getImageData(0, 0, 1, 1);
    if (data[3]! > 0) result = { color: rgbOf(data), alpha: data[3]! / 255 };
  }
  parsed.set(css, result);
  return result;
}

export async function takePicture(): Promise<Picture> {
  const base64 = await page.screenshot({
    save: false,
    base64: true,
    animations: "disabled",
    caret: "hide",
    scale: "css",
  } as never);
  const text = typeof base64 === "string" ? base64 : (base64 as { base64: string }).base64;
  const bytes = Uint8Array.from(atob(text), (char) => char.charCodeAt(0));
  const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
  const target = new OffscreenCanvas(bitmap.width, bitmap.height);
  const context = target.getContext("2d", { willReadFrequently: true })!;
  context.drawImage(bitmap, 0, 0);
  return { pixels: context.getImageData(0, 0, bitmap.width, bitmap.height), base64: text };
}

/** The colour most of the pixels in `rect` have, which is the surface behind text and symbols. */
export function surfaceIn({ pixels }: Picture, rect: DOMRect): ThemeRgbColor | null {
  const counts = new Map<number, number>();
  const left = Math.max(0, Math.floor(rect.left));
  const top = Math.max(0, Math.floor(rect.top));
  const right = Math.min(pixels.width, Math.ceil(rect.right));
  const bottom = Math.min(pixels.height, Math.ceil(rect.bottom));
  let best = -1;
  let most = 0;
  for (let y = top; y < bottom; y++) {
    for (let x = left; x < right; x++) {
      const at = (y * pixels.width + x) * 4;
      const key = (pixels.data[at]! << 16) | (pixels.data[at + 1]! << 8) | pixels.data[at + 2]!;
      const count = (counts.get(key) ?? 0) + 1;
      counts.set(key, count);
      if (count > most) {
        most = count;
        best = key;
      }
    }
  }
  return best < 0 ? null : { r: best >> 16, g: (best >> 8) & 255, b: best & 255 };
}

function visibleOpacity(element: Element): number {
  let opacity = 1;
  for (let node: Element | null = element; node; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (style.visibility !== "visible" || style.display === "none") return 0;
    opacity *= Number(style.opacity);
  }
  return opacity;
}

const isPainted = (element: Element, rect: DOMRect) => {
  if (rect.width < 3 || rect.height < 3) return false;
  const y = rect.top + rect.height / 2;
  return [0.1, 0.5, 0.9].every((part) => {
    const x = rect.left + rect.width * part;
    if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return false;
    const hit = document.elementFromPoint(x, y);
    return hit !== null && (hit.contains(element) || element.contains(hit));
  });
};

const isInactive = (element: Element) =>
  element.closest(
    ':disabled, [aria-disabled="true"], [data-disabled], [inert], [data-theme-audit-skip]',
  ) !== null;

const hex = ({ r, g, b }: ThemeRgbColor) =>
  `#${[r, g, b].map((part) => Math.round(part).toString(16).padStart(2, "0")).join("")}`;

function contrastOf(css: string, opacity: number, surface: ThemeRgbColor) {
  const paint = paintOf(css);
  if (!paint) return null;
  const shown = mixThemeRgbColors(surface, paint.color, paint.alpha * opacity);
  return { shown, contrast: themeContrastRatio(shown, surface) };
}

const place = (element: Element) => {
  const named = element.closest("[data-slot], [data-testid], [aria-label], button, [role]");
  return (
    named?.getAttribute("data-testid") ??
    named?.getAttribute("aria-label") ??
    named?.getAttribute("data-slot") ??
    named?.localName ??
    element.localName
  ).slice(0, 40);
};

/** Text under 4.5 and symbols under 3 against the pixels they stand on. */
export function contrastIssues(picture: Picture): string[] {
  const issues = new Map<string, string>();
  const report = (kind: string, element: Element, label: string, color: string, limit: number) => {
    return (rect: DOMRect, ground = rect) => {
      if (!isPainted(element, rect)) return;
      const surface = surfaceIn(picture, ground);
      if (!surface) return;
      const result = contrastOf(color, visibleOpacity(element), surface);
      if (!result || result.contrast >= limit - 0.05) return;
      const key = `${kind} "${label}" in ${place(element)}`;
      if (!issues.has(key)) {
        issues.set(
          key,
          `${key}: ${hex(result.shown)} on ${hex(surface)} ${result.contrast.toFixed(2)}`,
        );
      }
    };
  };
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  while (walker.nextNode()) {
    const node = walker.currentNode;
    const element = node.parentElement;
    const label = node.textContent?.trim().slice(0, 32);
    if (!element || !label || element.closest("script, style, svg, .sr-only")) continue;
    if (isInactive(element) || visibleOpacity(element) === 0) continue;
    range.selectNodeContents(node);
    const check = report("text", element, label, getComputedStyle(element).color, 4.5);
    for (const rect of range.getClientRects()) check(rect);
  }
  for (const field of document.querySelectorAll<HTMLInputElement>("input, textarea")) {
    if (isInactive(field) || !field.placeholder || field.value || !visibleOpacity(field)) continue;
    const { color } = getComputedStyle(field, "::placeholder");
    report("placeholder", field, field.placeholder, color, 4.5)(field.getBoundingClientRect());
  }
  for (const icon of document.querySelectorAll("svg")) {
    if (isInactive(icon) || visibleOpacity(icon) === 0) continue;
    // Claude's mark keeps its own colour in every theme, as logos may.
    if (icon.matches(".fill-\\[\\#d97757\\]")) continue;
    const shape = icon.querySelector("path, circle, rect, line, polyline, polygon");
    if (!shape) continue;
    const style = getComputedStyle(shape);
    const color = style.stroke !== "none" ? style.stroke : style.fill;
    const name = [...icon.classList].find((name) => name.startsWith("lucide-")) ?? "symbol";
    const opacity = Number(style.opacity);
    if (opacity < 1) continue;
    const rect = icon.getBoundingClientRect();
    // A strip beside the symbol: a filled symbol would otherwise count as its own ground.
    const box = icon.closest('[data-slot="checkbox-indicator"]')?.getBoundingClientRect();
    const beside = box ?? new DOMRect(rect.left - 3, rect.top, 2, rect.height);
    report("symbol", icon, name, color, 3)(rect, beside);
  }
  return [...issues.values()];
}

const SELECTED = [
  ['[role="tab"][aria-selected="true"]', '[role="tab"][aria-selected="false"]'],
  ["[data-sidebar-row][aria-current]", "[data-sidebar-row]:not([aria-current])"],
] as const;
export const SELECTED_CONTRAST = 1.19;

const edge = (element: Element) => {
  const rect = element.getBoundingClientRect();
  return new DOMRect(rect.left + 3, rect.top + 6, Math.min(5, rect.width), rect.height - 12);
};

/** A selected tab or row whose filled surface is too close to the one of its neighbour. */
export function selectionIssues(
  picture: Picture,
  pairs: ReadonlyArray<readonly [string, string]> = SELECTED,
): string[] {
  return pairs.flatMap(([selected, other]) => {
    const shown = (query: string) =>
      [...document.querySelectorAll(query)].find((element) =>
        isPainted(element, element.getBoundingClientRect()),
      );
    const [first, second] = [shown(selected), shown(other)];
    if (!first || !second) return [];
    const [filled, plain] = [surfaceIn(picture, edge(first)), surfaceIn(picture, edge(second))];
    if (!filled || !plain) return [];
    const contrast = themeContrastRatio(filled, plain);
    return contrast < SELECTED_CONTRAST
      ? [`selected ${place(first)}: ${hex(filled)} next to ${hex(plain)} ${contrast.toFixed(2)}`]
      : [];
  });
}
