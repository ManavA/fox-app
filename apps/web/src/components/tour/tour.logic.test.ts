import { describe, expect, it } from "vite-plus/test";

import { nextStep, placeAfter, placeCard, tourSteps, type TourFact } from "./tour.logic";

describe("the walk", () => {
  it("goes on only for what the present step waits for", () => {
    const done: ReadonlyArray<TourFact> = [
      "undone",
      "sent",
      "detail-changed",
      "restored",
      "changes-shown",
      "undone",
      "restored",
      "terminal-shown",
      "sent",
      "sent",
      "note-saved",
      "sent",
      "search-opened",
    ];
    let place = { step: "ask", part: 0 } as Parameters<typeof placeAfter>[0];
    const seen = done.map((fact) => {
      place = placeAfter(place, fact, true);
      return `${place.step} ${place.part}`;
    });
    expect(seen).toEqual([
      "ask 0",
      "detail 0",
      "changes 0",
      "changes 0",
      "changes 1",
      "changes 2",
      "beside 0",
      "two 0",
      "memory 0",
      "memory 0",
      "memory 1",
      "find 0",
      "more 0",
    ]);
  });

  it("leaves out the changes without Git", () => {
    expect(nextStep("detail", false).step).toBe("beside");
    expect(tourSteps(false)).toHaveLength(6);
  });
});

describe("the card", () => {
  const card = { width: 320, height: 160 };
  const covers = (
    place: { left: number; top: number },
    box: { left: number; top: number; width: number; height: number },
  ) =>
    place.left < box.left + box.width &&
    box.left < place.left + card.width &&
    place.top < box.top + box.height &&
    box.top < place.top + card.height;

  it.each([
    ["composer", { left: 400, top: 700, width: 700, height: 120 }],
    ["composer of a phone", { left: 0, top: 640, width: 390, height: 140 }, 390, 800],
    ["button at the top right", { left: 1300, top: 8, width: 60, height: 24 }],
    ["button at the top of a phone", { left: 340, top: 8, width: 40, height: 40 }, 390, 800],
  ])("stays off the %s", (_name, target, width = 1440, height = 900) => {
    const place = placeCard(card, { width, height }, target, []);
    expect(covers(place, target)).toBe(false);
    expect(place.left).toBeGreaterThanOrEqual(0);
    expect(place.left + card.width).toBeLessThanOrEqual(width);
    expect(place.top + card.height).toBeLessThanOrEqual(height);
  });

  it("moves off a menu that opens under the control", () => {
    const target = { left: 1300, top: 8, width: 60, height: 24 };
    const menu = { left: 1160, top: 36, width: 200, height: 300 };
    const place = placeCard(card, { width: 1440, height: 900 }, target, [menu]);
    expect(covers(place, target) || covers(place, menu)).toBe(false);
  });
});
