import { observeResize } from "./lib/observeResize";
import { glideFrom, motionTiming } from "./motion";

const SCROLLS = /auto|scroll/;

/** What lies below an element in the flow, up to the box that scrolls it. */
function followersOf(element: HTMLElement): HTMLElement[] {
  const view = element.ownerDocument.defaultView ?? window;
  const { top, bottom } = element.getBoundingClientRect();
  const edge = Math.max(top, bottom - (Number.parseFloat(getComputedStyle(element).height) || 0));
  const followers: HTMLElement[] = [];
  let level: HTMLElement | null = element;
  while (level !== null && level !== view.document.body) {
    let next = level.nextElementSibling;
    while (next !== null) {
      const rect = next.getBoundingClientRect();
      if (rect.top > view.innerHeight) break;
      if (next instanceof view.HTMLElement && rect.height > 0 && rect.top >= edge - 1) {
        const { position } = view.getComputedStyle(next);
        if (position === "static" || position === "relative") followers.push(next);
      }
      next = next.nextElementSibling;
    }
    level = level.parentElement;
    if (level !== null && SCROLLS.test(view.getComputedStyle(level).overflowY)) break;
  }
  return followers;
}

/** Glides what lies below an element that just grew or shrank by `delta`. */
function glideFollowers(element: HTMLElement, delta: number) {
  for (const follower of followersOf(element)) {
    const shift = new DOMMatrixReadOnly(getComputedStyle(follower).transform).m42;
    glideFrom(follower, { y: shift - delta });
  }
}

/** Ref for a `CollapsiblePanel`: its height is final at once, and what lies below glides. */
export function observeFold(panel: HTMLElement | null) {
  if (panel === null) return;
  const move = (delta: number) => {
    if (motionTiming("move").duration > 0 && delta !== 0) glideFollowers(panel, delta);
  };
  if (panel.hasAttribute("data-starting-style")) move(panel.offsetHeight);
  let open = !panel.hasAttribute("data-closed");
  const observer = new MutationObserver(() => {
    const next = !panel.hasAttribute("data-closed");
    if (next === open) return;
    open = next;
    move(next ? panel.offsetHeight : -panel.offsetHeight);
  });
  observer.observe(panel, { attributes: true, attributeFilter: ["data-closed"] });
  return () => observer.disconnect();
}

/** Ref for a box whose content changes height: uncovers the new part while what lies below glides. */
export function observeGrowth(box: HTMLElement | null) {
  if (box === null) return;
  let height: number | null = null;
  return observeResize(box, () => {
    const next = box.offsetHeight;
    const previous = height;
    height = next;
    const timing = motionTiming("move");
    if (previous === null || previous === next || timing.duration === 0) return;
    glideFollowers(box, next - previous);
    if (next > previous) {
      box.animate(
        [{ clipPath: `inset(0 0 ${next - previous}px 0)` }, { clipPath: "inset(0)" }],
        timing,
      );
    }
  });
}

/**
 * Ref for a box that stands on the lower edge of a chat: it grows upwards from its old place.
 * Another chat, or a new place for the box, shows at once.
 */
export function observeRise(box: HTMLElement | null) {
  if (box === null) return;
  const place = () =>
    `${box.closest<HTMLElement>("[data-chat-thread-key]")?.dataset.chatThreadKey}:${box.dataset.glideY}`;
  let last: { height: number; place: string } | null = null;
  return observeResize(box, () => {
    const next = { height: box.offsetHeight, place: place() };
    const previous = last;
    last = next;
    if (previous === null || previous.place !== next.place || previous.height === next.height)
      return;
    const { transform } = getComputedStyle(box);
    const moved = transform === "none" ? 0 : new DOMMatrix(transform).m42;
    glideFrom(box, { y: next.height - previous.height + moved });
  });
}
