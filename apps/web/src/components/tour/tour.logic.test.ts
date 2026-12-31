import { describe, expect, it } from "vite-plus/test";

import { nextStep, placeAfter, placeCard, tourSteps, type TourFact } from "./tour.logic";

const all = tourSteps({ hasGit: true, hasPanes: true, hasRoom: true });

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
      place = placeAfter(place, fact, all);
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
    const steps = tourSteps({ hasGit: false, hasPanes: true, hasRoom: true });
    expect(nextStep("detail", steps).step).toBe("beside");
    expect(steps).toHaveLength(6);
  });

  it("goes from the steps of a chat to two agents in the Classic layout", () => {
    expect(
      nextStep("detail", tourSteps({ hasGit: true, hasPanes: false, hasRoom: true })).step,
    ).toBe("two");
  });
});

it("puts nothing beside the chat in a narrow window", () => {
  expect(tourSteps({ hasGit: true, hasPanes: true, hasRoom: false })).not.toContain("beside");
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
    // The card is measured where it stands, so it brings its present place along.
    const shown = { left: 1108, top: 44, ...card };
    const place = placeCard(shown, { width: 1440, height: 900 }, target, [menu]);
    expect(covers(place, target) || covers(place, menu)).toBe(false);
  });

  it("leaves a menu free even where only the composer is left", () => {
    const target = { left: 153, top: 74, width: 28, height: 28 };
    const menu = { left: 153, top: 106, width: 160, height: 36 };
    const composer = { left: 0, top: 640, width: 390, height: 150 };
    const place = placeCard(card, { width: 390, height: 800 }, target, [menu], [composer]);
    expect(covers(place, target) || covers(place, menu)).toBe(false);
  });
});
