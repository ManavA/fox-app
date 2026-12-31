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
  /** How many facts of this step have been seen. All of them: the person looks, then presses Next. */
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

const GOES_ON_BY_ITSELF: ReadonlyArray<TourStep> = ["ask", "find"];

export const isStepDone = ({ step, part }: TourPlace) =>
  FACTS[step].length > 0 && part >= FACTS[step].length;

/** Changes need Git. The Classic layout has no panes, and a narrow window shows only one at a time. */
export const tourSteps = ({
  hasGit,
  hasPanes,
  hasRoom,
  hasTwoAgents,
  hasNotes,
}: Record<"hasGit" | "hasPanes" | "hasRoom" | "hasTwoAgents" | "hasNotes", boolean>) =>
  TOUR_STEPS.filter(
    (step) =>
      step !== "more" &&
      (step !== "changes" || (hasGit && hasPanes)) &&
      (step !== "beside" || (hasPanes && hasRoom)) &&
      (step !== "two" || hasTwoAgents) &&
      (step !== "memory" || hasNotes),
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
  return place.part + 1 < facts.length || !GOES_ON_BY_ITSELF.includes(place.step)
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
const touches = (a: Box, b: Box) =>
  a.left < b.left + b.width &&
  b.left < a.left + a.width &&
  a.top < b.top + b.height &&
  b.top < a.top + a.height;

/** The empty room between two boxes that do not touch. */
const distance = (a: Box, b: Box) =>
  Math.hypot(
    Math.max(0, a.left - b.left - b.width, b.left - a.left - a.width),
    Math.max(0, a.top - b.top - b.height, b.top - a.top - a.height),
  );

/**
 * The free place nearest to the control, or to the lower right corner without one. Null when the
 * card would cover the control or anything in `keepFree` everywhere. A card that lies well stays.
 */
export function placeCard(
  card: Pick<Box, "width" | "height">,
  view: Pick<Box, "width" | "height">,
  target: Box | null,
  keepFree: ReadonlyArray<Box>,
  present: Pick<Box, "left" | "top"> | null = null,
): Pick<Box, "left" | "top"> | null {
  const right = view.width - card.width - GAP;
  const bottom = view.height - card.height - GAP;
  const boxes = target === null ? keepFree : [target, ...keepFree];
  const near = target ?? { left: view.width, top: view.height, width: 0, height: 0 };
  const isFree = ({ left, top }: Pick<Box, "left" | "top">) => {
    const box = { left, top, width: card.width, height: card.height };
    return (
      left <= right && top >= GAP && top <= bottom && !boxes.some((other) => touches(box, other))
    );
  };
  if (present !== null && isFree(present)) return present;
  // A free place, if there is one, touches the edge of the window or of a box.
  const lefts = [
    near.left + near.width / 2 - card.width / 2,
    right,
    GAP,
    ...boxes.flatMap(({ left, width }) => [left - card.width - GAP, left + width + GAP]),
  ];
  const tops = [
    bottom,
    GAP,
    ...boxes.flatMap(({ top, height }) => [top - card.height - GAP, top + height + GAP]),
  ];
  let best: Pick<Box, "left" | "top"> | null = null;
  let least = Infinity;
  for (const wanted of lefts) {
    const left = Math.max(GAP, Math.min(wanted, right));
    for (const top of tops) {
      const far = distance({ left, top, width: card.width, height: card.height }, near);
      if (far < least && isFree({ left, top })) {
        best = { left, top };
        least = far;
      }
    }
  }
  return best;
}
