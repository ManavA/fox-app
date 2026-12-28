import { expect, it } from "vite-plus/test";

import { dotenvNameLine, sourceHighlightLanguage } from "./highlightingExtensions.ts";

it.each([
  ["view.tsx", "tsx"],
  ["view.vue", "vue"],
  ["view.svelte", "svelte"],
  ["docs/README.MD", "markdown"],
  ["project/.env.local", "dotenv"],
  ["build/Containerfile.dev", "dockerfile"],
  ["Makefile.local", "makefile"],
  ["project/Info.plist", "xml"],
  ["unknown-artifact", "text"],
])("selects a source grammar for %s", (path, language) => {
  expect(sourceHighlightLanguage(path)).toBe(language);
});

it("keeps environment variable names without rendering values or continuation lines", () => {
  expect(
    ["export FEATURE_KEY=abc", 'MULTILINE="open', 'continue"', ""].map(dotenvNameLine),
  ).toEqual(["export FEATURE_KEY=…", "MULTILINE=…", "…", ""]);
});
