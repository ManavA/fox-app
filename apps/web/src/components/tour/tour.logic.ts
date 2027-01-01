/** The steps of the short walk, in order. "more" is the last card, with links and no step. */
export const TOUR_STEPS = ["ask", "changes", "find", "more"] as const;
export type TourStep = (typeof TOUR_STEPS)[number];

/** Something the person did, seen in the app itself. */
export type TourFact = "sent" | "changes-shown" | "search-opened";

export interface TourPlace {
  readonly step: TourStep;
  /** How many facts of this step have been seen. All of them: the person looks, then presses Next. */
  readonly part: number;
}

const FACTS: Record<TourStep, ReadonlyArray<TourFact>> = {
  ask: ["sent"],
  changes: ["changes-shown"],
  find: ["search-opened"],
  more: [],
};

const GOES_ON_BY_ITSELF: ReadonlyArray<TourStep> = ["ask", "find"];

export const isStepDone = ({ step, part }: TourPlace) =>
  FACTS[step].length > 0 && part >= FACTS[step].length;

/** Changes need Git, and the Classic layout has no button for them. */
export const tourSteps = ({ hasGit, hasPanes }: Record<"hasGit" | "hasPanes", boolean>) =>
  TOUR_STEPS.filter((step) => step !== "more" && (step !== "changes" || (hasGit && hasPanes)));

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

/** The step before this one, or null at the first. */
export const stepBefore = (step: TourStep, steps: ReadonlyArray<TourStep>) =>
  (step === "more" ? steps.at(-1) : steps[steps.indexOf(step) - 1]) ?? null;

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

const isFreeOf = (box: Box, boxes: ReadonlyArray<Box>) =>
  !boxes.some((other) => touches(box, other));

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
    return left <= right && top >= GAP && top <= bottom && isFreeOf(box, boxes);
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
    near.top + near.height / 2 - card.height / 2,
    bottom,
    GAP,
    ...boxes.flatMap(({ top, height }) => [top - card.height - GAP, top + height + GAP]),
  ];
  let best: Pick<Box, "left" | "top"> | null = null;
  let least = Infinity;
  for (const wanted of lefts) {
    const left = Math.max(GAP, Math.min(wanted, right));
    for (const height of tops) {
      const top = Math.max(GAP, Math.min(height, bottom));
      const far = distance({ left, top, width: card.width, height: card.height }, near);
      if (far < least && isFree({ left, top })) {
        best = { left, top };
        least = far;
      }
    }
  }
  return best;
}

const LEAST_SPOT = 80;
/** A control that fills the window is lit only in its upper part, so that the card has room below. */
export function roomBeside(
  card: Pick<Box, "width" | "height">,
  view: Pick<Box, "width" | "height">,
  target: Box,
  message: ReadonlyArray<Box>,
): Box {
  if (placeCard(card, view, target, message) !== null) return target;
  const height = view.height - card.height - 3 * GAP - target.top;
  return height < LEAST_SPOT ? target : { ...target, height: Math.min(target.height, height) };
}

/** Farther away than this, the eye no longer joins the card to its control. */
const NEAR = 96;

/**
 * The place of the card: beside the control and free of the message box, and of the other things
 * too when that leaves it near. With no room at all it lies at the lower edge.
 */
export function placeGuide({
  card,
  view,
  target,
  message,
  others,
  present = null,
}: {
  readonly card: Pick<Box, "width" | "height">;
  readonly view: Pick<Box, "width" | "height">;
  readonly target: Box | null;
  readonly message: ReadonlyArray<Box>;
  readonly others: ReadonlyArray<Box>;
  readonly present?: Pick<Box, "left" | "top"> | null;
}): Pick<Box, "left" | "top"> {
  const free = placeCard(card, view, target, [...message, ...others], present);
  if (
    free !== null &&
    (target === null ||
      distance({ ...free, width: card.width, height: card.height }, target) <= NEAR)
  ) {
    return free;
  }
  return (
    placeCard(card, view, target, message, present) ?? {
      left: Math.max(0, (view.width - card.width) / 2),
      top: Math.max(0, view.height - card.height - GAP),
    }
  );
}

export interface Pointer {
  readonly side: "left" | "right" | "top" | "bottom";
  /** From the upper or left corner of the card. */
  readonly at: number;
}
const CORNER = 20;

/** Where the card points to its control, or null when the two do not lie side by side. */
export function pointerOf(card: Box, target: Box): Pointer | null {
  const middle = (start: number, size: number, other: number, otherSize: number) => {
    const from = Math.max(start, other);
    const to = Math.min(start + size, other + otherSize);
    return to <= from ? null : Math.max(CORNER, Math.min((from + to) / 2 - start, size - CORNER));
  };
  const across = middle(card.left, card.width, target.left, target.width);
  const down = middle(card.top, card.height, target.top, target.height);
  const gaps = [
    { side: "left", gap: card.left - target.left - target.width, at: down },
    { side: "right", gap: target.left - card.left - card.width, at: down },
    { side: "top", gap: card.top - target.top - target.height, at: across },
    { side: "bottom", gap: target.top - card.top - card.height, at: across },
  ] as const;
  for (const { side, gap, at } of gaps) {
    if (at !== null && gap >= 0) return { side, at };
  }
  return null;
}
