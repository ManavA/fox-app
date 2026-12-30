import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as NodeURL from "node:url";
import { CLAUDE_LOGO_PATH, OPENAI_LOGO_PATH } from "../apps/web/src/components/logoPaths.ts";
import {
  modelVendorIcon,
  providerClients,
  xaiIcon,
} from "../packages/client-runtime/src/providerClients.ts";
import type { ProviderIcon } from "../packages/provider-core/src/client.ts";

const path = (relative: string) =>
  NodeURL.fileURLToPath(new URL("../" + relative, import.meta.url));
export const logosOutput = path("apps/mac/Sources/FoxMac/ProviderArtwork.swift");

const themed = { light: "#000", dark: "#fff" };
const token = "FOX_LOGO_INK";
const quoted = (text: string) => JSON.stringify(text);
function neutral(hex: string): boolean {
  const digits = hex.slice(1);
  const channels = digits.length === 3 ? [...digits].map((c) => c + c) : digits.match(/../g);
  const rgb = channels?.map((c) => Number.parseInt(c, 16)) ?? [];
  return rgb.length === 3 && Math.max(...rgb) - Math.min(...rgb) <= 8;
}

function vector(icon: ProviderIcon, mode: "light" | "dark"): string {
  const singleInk =
    neutral(icon.fill.light) &&
    neutral(icon.fill.dark) &&
    icon.fill.light !== icon.fill.dark &&
    !icon.paths.some((p) => p.fill || p.gradient);
  const tint = singleInk ? token : icon.fill[mode];
  const elements = icon.paths.map((p, index) => {
    const id = `g${index}`;
    const gradient = p.gradient;
    const definition = gradient
      ? `<defs><linearGradient id="${id}" x1="${gradient.x1}" y1="${gradient.y1}" x2="${gradient.x2}" y2="${gradient.y2}" gradientUnits="userSpaceOnUse">${gradient.stops.map((s) => `<stop offset="${s.offset}" stop-color="${s.color}"/>`).join("")}</linearGradient></defs>`
      : "";
    const fill = p.fill ? p.fill[mode] : gradient ? `url(#${id})` : tint;
    return `${definition}<path d="${p.d}" fill="${fill}" fill-rule="${p.fillRule ?? "nonzero"}"/>`;
  });
  const [, , width, height] = icon.viewBox.trim().split(/\s+/);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${icon.viewBox}">${elements.join("")}</svg>`;
}

export const generateLogos = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const web = yield* fs.readFileString(path("apps/web/src/components/Icons.tsx"));
  const providerView = yield* fs.readFileString(
    path("apps/web/src/components/chat/ProviderInstanceIcon.tsx"),
  );
  const mapping = providerView.split("const PROVIDER_ICON_BY_PROVIDER")[1]?.split("};")[0];
  if (!mapping) throw new Error("Missing provider icon mapping");
  const icons = new Map<string, ProviderIcon>([["grok", xaiIcon]]);
  const logoPaths = { CLAUDE_LOGO_PATH, OPENAI_LOGO_PATH };
  for (const [, driver, component] of mapping.matchAll(
    /ProviderDriverKind\.make\("([^"]+)"\)\]: (\w+)/g,
  )) {
    if (driver === "antigravity") continue;
    const source = web.split(`export const ${component}:`)[1]?.split("</svg>")[0];
    const viewBox = source?.match(/viewBox="([^"]+)"/)?.[1];
    const brand = source?.match(/fill-\[(#[\da-f]+)\]/i)?.[1];
    const paths = [...(source?.matchAll(/<path\b([^>]+)>/g) ?? [])].map(([, attributes]) => {
      const literal = attributes?.match(/ d="([^"]+)"/)?.[1];
      const variable = attributes?.match(/ d=\{(\w+)\}/)?.[1];
      const d = literal ?? logoPaths[variable as keyof typeof logoPaths];
      if (!d) throw new Error(`Missing SVG path for ${component}`);
      return {
        d,
        fillRule: attributes?.includes('fillRule="evenodd"') ? "evenodd" : "nonzero",
      } as const;
    });
    if (!viewBox || paths.length === 0) throw new Error(`Missing SVG for ${component}`);
    const fill = brand ? { light: brand, dark: brand } : themed;
    icons.set(driver === "openrouter" ? "openrouter-driver" : driver!, { viewBox, fill, paths });
  }
  for (const { driverKind, icon } of providerClients.definitions) {
    if (icon) icons.set(driverKind, icon);
  }
  for (const vendor of ["openrouter", "deepseek", "opencode", "dsh"]) {
    const icon = modelVendorIcon(vendor);
    if (!icon) throw new Error(`Missing model artwork for ${vendor}`);
    icons.set(vendor, icon);
  }
  const images = [...icons].map(([key, icon]) => {
    const light = vector(icon, "light");
    const dark = vector(icon, "dark");
    return `    "${key}": .svg(${quoted(light)}, ${light === dark ? "nil" : quoted(dark)}),`;
  });
  // The web sources for these two marks are already images.
  const antigravity = web.match(
    /ANTIGRAVITY_ICON_DATA_URL =\s*"data:image\/png;base64,([^"]+)"/,
  )?.[1];
  if (!antigravity) throw new Error("Missing Antigravity artwork");
  const gemini = yield* fs.readFile(path("apps/web/src/components/mcp/logos/gemini.png"));
  images.push(`    "antigravity": .png("${antigravity}"),`);
  images.push(`    "gemini": .png("${Buffer.from(gemini).toString("base64")}"),`);
  const fox = yield* fs.readFileString(path("assets/fox/icon.svg"));
  images.push(
    `    "fox-app": .svg(${quoted(fox.replace("<svg ", '<svg width="120" height="120" ').trim())}, nil),`,
  );
  const families = providerClients.definitions.flatMap(({ driverKind, modelFamilies }) =>
    modelFamilies?.length ? [`    "${driverKind}": ${JSON.stringify(modelFamilies)},`] : [],
  );
  return `// Generated by scripts/fox-mac-logos.ts.

extension ProviderLogo {
  static let artwork: [String: Artwork] = [
${images.join("\n")}
  ]

  static let modelFamilies: [String: [String]] = [
${families.join("\n")}
  ]
}
`;
});

if (import.meta.main) {
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    yield* fs.writeFileString(logosOutput, yield* generateLogos);
  }).pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
}
