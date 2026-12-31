const LEAST_DISTANCE = 64;

/** A sideways swipe, unless the finger was on something that scrolls sideways itself. */
export function swipeDirection(
  dx: number,
  dy: number,
  path: ReadonlyArray<EventTarget>,
): 1 | -1 | null {
  if (Math.abs(dx) < LEAST_DISTANCE || Math.abs(dx) < Math.abs(dy) * 2) return null;
  const scrolls = path.some(
    (target) =>
      target instanceof HTMLElement &&
      target.scrollWidth > target.clientWidth + 1 &&
      /^(?:auto|scroll)$/.test(getComputedStyle(target).overflowX),
  );
  return scrolls ? null : dx < 0 ? 1 : -1;
}
