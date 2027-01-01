import { describe, expect, it } from "vite-plus/test";

import { searchableSettingPlace } from "../settings/settingsSearch";
import { featureOf, FEATURES, type Here, missingFor } from "./features";
import { THIS_BETA } from "./walkthroughStore";

const PAGES = import.meta.glob("../../../../../docs/user/*.md");
const PICTURES = import.meta.glob("./pictures/*.webp");
const SOURCES = Object.values(
  import.meta.glob<string>(["../../**/*.tsx", "!../../**/*.test.tsx"], {
    query: "?raw",
    import: "default",
    eager: true,
  }),
).join("\n");

const ROUTES = import.meta.glob<string>("../../routeTree.gen.ts", {
  query: "?raw",
  import: "default",
  eager: true,
})["../../routeTree.gen.ts"]!;

/** The buttons of the panes carry the kind of their pane. */
const isInSource = (mark: string) =>
  SOURCES.includes(mark) ||
  SOURCES.includes(mark.replace(/^data-tour=(".+")$/u, 'data-tour={plan.state === "on" ? $1')) ||
  (mark.startsWith('data-tour="pane-') &&
    SOURCES.includes("data-tour={`pane-${kind}`}") &&
    SOURCES.includes(`kind="${mark.slice('data-tour="pane-'.length, -1)}"`));

/** The attributes that a selector asks for, as they stand in the source. */
const marksOf = (anchor: string) =>
  [...anchor.matchAll(/\[([\w-]+)(?:="([^"]+)")?\]/gu)].map(([, name, value]) =>
    value === undefined ? name! : `${name}="${value}"`,
  );

describe("the cards of the walkthrough", () => {
  it("have one id each", () => {
    expect(new Set(FEATURES.map(({ id }) => id)).size).toBe(FEATURES.length);
  });

  it.each(FEATURES)("$id marks something in every step, in two sentences at most", ({ steps }) => {
    for (const { place, text, instead, otherwise, withoutNotes } of steps) {
      expect(place.kind === "setting" || place.anchor !== undefined).toBe(true);
      for (const said of [text, ...Object.values(instead ?? {}), otherwise, withoutNotes]) {
        if (said === undefined) continue;
        const words = String(said).replace(/"[^"]*"/gu, "X");
        expect(words.match(/[.?!](?=\s|$)/gu)?.length ?? 0, words).toBeLessThanOrEqual(2);
        expect(words).not.toMatch(/marked button/u);
      }
    }
  });

  it.each(FEATURES)("$id points to what is there", ({ id, help, since, steps }) => {
    expect(since).toBeLessThanOrEqual(THIS_BETA);
    expect(PAGES).toHaveProperty([`../../../../../docs/user/${help}.md`]);
    for (const mode of ["light", "dark"]) {
      expect(PICTURES).toHaveProperty([`./pictures/${id}-${mode}.webp`]);
    }
    for (const { place } of steps) {
      if (place.kind === "setting") {
        expect(searchableSettingPlace(place.id).to).toMatch(/^\/settings\//u);
        expect(SOURCES.includes(`"${place.id}"`), place.id).toBe(true);
        continue;
      }
      if (place.kind === "page") expect(ROUTES).toContain(`'${place.to}': typeof`);
      for (const mark of marksOf(place.anchor ?? "")) expect(isInSource(mark), mark).toBe(true);
    }
  });

  it("are offered only where their places are", () => {
    const here: Here = {
      hasSample: true,
      hasMemory: true,
      hasBots: true,
      hasTabs: true,
      settings: new Set(
        FEATURES.flatMap(({ steps }) => steps.map(({ place }) => place)).flatMap((place) =>
          place.kind === "setting" ? [place.id] : [],
        ),
      ),
    };
    const without = (change: Partial<Here>) =>
      Object.fromEntries(
        FEATURES.flatMap((feature) => {
          const missing = missingFor(feature, { ...here, ...change });
          return missing === null ? [] : [[feature.id, missing]];
        }),
      );
    expect(without({})).toEqual({});
    expect(Object.keys(without({ hasTabs: false }))).toEqual([
      "beside",
      "changes",
      "terminals",
      "browser",
    ]);
    expect(Object.keys(without({ hasMemory: false }))).toEqual(["memory"]);
    expect(Object.keys(without({ hasBots: false }))).toEqual(["bots"]);
    expect(without({ hasSample: false })).toMatchObject({
      commander: "computer",
      terminals: "computer",
      race: "computer",
    });
    const settings = new Set([...here.settings].filter((id) => id !== "phone-pairing"));
    expect(missingFor(featureOf("phone")!, { ...here, settings })).toBe("computer");
  });
});
