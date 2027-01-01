import { describe, expect, it } from "vite-plus/test";

import {
  isStepDone,
  nextStep,
  placeAfter,
  placeCard,
  tourSteps,
  type TourFact,
} from "./tour.logic";

describe("the walk", () => {
  const steps = tourSteps({ hasGit: true, hasPanes: true });

  it("counts only what the present step waits for, and lets the person look before Next", () => {
    let place = { step: "ask", part: 0 } as Parameters<typeof placeAfter>[0];
    const see = (fact: TourFact) => {
      place = placeAfter(place, fact, steps);
      return `${place.step} ${place.part}${isStepDone(place) ? " done" : ""}`;
    };
    expect([see("changes-shown"), see("sent")]).toEqual(["ask 0", "changes 0"]);
    expect([see("sent"), see("changes-shown")]).toEqual(["changes 0", "changes 1 done"]);
    place = nextStep(place.step, steps);
    expect(see("search-opened")).toBe("more 0");
  });

  it("leaves out the changes where they cannot be shown", () => {
    expect(tourSteps({ hasGit: false, hasPanes: true })).toEqual(["ask", "find"]);
    expect(tourSteps({ hasGit: true, hasPanes: false })).toEqual(["ask", "find"]);
  });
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

  it("stays where it lies while nothing comes under it", () => {
    const view = { width: 1280, height: 800 };
    const present = { left: 500, top: 300 };
    expect(placeCard(card, view, right(1280), [], present)).toEqual(present);
    const row = { left: 480, top: 400, width: 200, height: 20 };
    expect(placeCard(card, view, right(1280), [row], present)).not.toEqual(present);
  });

  it("finds no place where the message box leaves no room", () => {
    const composer = { left: 0, top: 150, width: 390, height: 200 };
    expect(placeCard(card, { width: 390, height: 400 }, composer, [])).toBeNull();
  });
});
