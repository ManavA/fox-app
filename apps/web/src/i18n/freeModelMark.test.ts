import { expect, it } from "vite-plus/test";

import en from "./translations/en.json";

const catalogs = import.meta.glob<Record<string, unknown>>("./translations/*.json", {
  eager: true,
  import: "default",
});

it("names a free model in the language of the person", () => {
  const keys = Object.entries(en).flatMap(([key, text]) => (text === "Free" ? [key] : []));
  const english = Object.entries(catalogs).flatMap(([file, texts]) =>
    file.endsWith("/en.json") ? [] : keys.filter((key) => texts[key] === "Free").map(() => file),
  );
  expect(keys.length).toBeGreaterThan(0);
  expect(english).toEqual([]);
});
