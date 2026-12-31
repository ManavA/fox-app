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
  const card = { width: 320, height: 176 };
  const right = (width: number) => ({ left: width - 60, top: 8, width: 48, height: 28 });
  const newChat = (width: number, left: number) => {
    const room = Math.min(width - left - 24, 928);
    const start = left + (width - left - room) / 2;
    return {
      target: { left: start, top: 342, width: room, height: 164 },
      keepFree: [{ left: start, top: 255, width: room, height: 42 }],
    };
  };
  const panel = (width: number, height: number, left: number) => ({
    target: { left: left + 80, top: 80, width: 28, height: 28 },
    keepFree: [
      { left, top: 180, width: width - left, height: 60 },
      { left: Math.min(268, left), top: height - 160, width: Math.max(1, left - 280), height: 112 },
    ],
  });

  it.each([
    [390, 800, 0, 0],
    [778, 900, 220, 330],
    [1024, 768, 255, 675],
    [1280, 800, 255, 800],
    [1920, 1080, 255, 1410],
  ])("covers nothing it is about at %i", (width, height, side, split) => {
    const composer = { left: side + 12, top: height - 160, width: width - side - 24, height: 112 };
    const menu = { left: width - 230, top: 40, width: 220, height: 260 };
    for (const { target, keepFree } of [
      newChat(width, side),
      panel(width, height, split),
      { target: right(width), keepFree: [composer] },
      { target: right(width), keepFree: [composer, menu] },
      { target: null, keepFree: [composer] },
    ]) {
      const place = placeCard(card, { width, height }, target, keepFree);
      expect(place).not.toBeNull();
      const { left, top } = place!;
      expect(Math.min(left, top)).toBeGreaterThanOrEqual(0);
      expect(left + card.width).toBeLessThanOrEqual(width);
      expect(top + card.height).toBeLessThanOrEqual(height);
      for (const box of target === null ? keepFree : [target, ...keepFree]) {
        const isBeside =
          left >= box.left + box.width ||
          box.left >= left + card.width ||
          top >= box.top + box.height ||
          box.top >= top + card.height;
        expect(isBeside, JSON.stringify({ place, box })).toBe(true);
      }
    }
  });

  it("finds no place where the message box leaves no room", () => {
    const composer = { left: 0, top: 150, width: 390, height: 200 };
    expect(placeCard(card, { width: 390, height: 400 }, composer, [])).toBeNull();
  });
});
