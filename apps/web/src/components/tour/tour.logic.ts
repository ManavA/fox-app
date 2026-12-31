/** The steps of the walk, in order. "more" is the last card, with links and no step. */
export const TOUR_STEPS = [
  "ask",
  "detail",
  "changes",
  "beside",
  "two",
  "memory",
  "find",
  "more",
] as const;
export type TourStep = (typeof TOUR_STEPS)[number];

/** Something the person did, seen in the app itself. */
export type TourFact =
  | "sent"
  | "detail-changed"
  | "changes-shown"
  | "undone"
  | "restored"
  | "terminal-shown"
  | "note-saved"
  | "search-opened";

export interface TourPlace {
  readonly step: TourStep;
  /** How many facts of this step have been seen. */
  readonly part: number;
}

const FACTS: Record<TourStep, ReadonlyArray<TourFact>> = {
  ask: ["sent"],
  detail: ["detail-changed"],
  changes: ["changes-shown", "undone", "restored"],
  beside: ["terminal-shown"],
  two: ["sent"],
  memory: ["note-saved", "sent"],
  find: ["search-opened"],
  more: [],
};

/** Changes need Git. The Classic layout has no panes, and a narrow window shows only one at a time. */
export const tourSteps = ({
  hasGit,
  hasPanes,
  hasRoom,
}: Record<"hasGit" | "hasPanes" | "hasRoom", boolean>) =>
  TOUR_STEPS.filter(
    (step) =>
      step !== "more" &&
      (step !== "changes" || (hasGit && hasPanes)) &&
      (step !== "beside" || (hasPanes && hasRoom)),
  );

export function nextStep(step: TourStep, steps: ReadonlyArray<TourStep>): TourPlace {
  return { step: steps[steps.indexOf(step) + 1] ?? "more", part: 0 };
}

/** The place after `fact`; the same place when this step does not wait for it. */
export function placeAfter(
  place: TourPlace,
  fact: TourFact,
  steps: ReadonlyArray<TourStep>,
): TourPlace {
  const facts = FACTS[place.step];
  if (facts[place.part] !== fact) return place;
  return place.part + 1 < facts.length
    ? { ...place, part: place.part + 1 }
    : nextStep(place.step, steps);
}

export interface Box {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

const GAP = 12;
/** Corners at the top stay under the bar with the tabs and buttons. */
const BAR = 52;

const overlap = (a: Box, b: Box) =>
  Math.max(0, Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left)) *
  Math.max(0, Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top));

/**
 * Where the card goes: beside the control if it fits, else in the corner that covers least of the
 * control and of what is open over the page. Only between equal places does it spare the composers.
 */
export function placeCard(
  card: Pick<Box, "width" | "height">,
  view: Pick<Box, "width" | "height">,
  target: Box | null,
  open: ReadonlyArray<Box>,
  composers: ReadonlyArray<Box> = [],
): Pick<Box, "left" | "top"> {
  const right = view.width - card.width - GAP;
  const bottom = view.height - card.height - GAP;
  const across = (left: number) => Math.min(Math.max(GAP, left), Math.max(GAP, right));
  const down = (top: number) => Math.min(Math.max(GAP, top), Math.max(GAP, bottom));
  const corners = [
    { left: right, top: bottom },
    { left: right, top: BAR },
    { left: GAP, top: bottom },
    { left: GAP, top: BAR },
  ].map(({ left, top }) => ({ left: across(left), top: down(top) }));
  const middle = target && target.left + target.width / 2 - card.width / 2;
  const around =
    target === null || middle === null
      ? []
      : [
          { left: across(middle), top: target.top - card.height - GAP },
          { left: across(middle), top: target.top + target.height + GAP },
          { left: target.left - card.width - GAP, top: down(target.top) },
          { left: target.left + target.width + GAP, top: down(target.top) },
        ].filter(({ left, top }) => left >= GAP && top >= GAP && left <= right && top <= bottom);
  const avoid = target === null ? open : [target, ...open];
  let best = corners[0]!;
  let least = Infinity;
  const cover = (place: Pick<Box, "left" | "top">, boxes: ReadonlyArray<Box>) =>
    boxes.reduce((sum, box) => sum + overlap({ ...card, ...place }, box), 0);
  for (const place of [...around, ...corners]) {
    const covered = cover(place, avoid) * 1e6 + cover(place, composers);
    if (covered < least) [best, least] = [place, covered];
    if (least === 0) break;
  }
  return best;
}
