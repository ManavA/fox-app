import type { MotionStyle } from "@t3tools/contracts/settings";
import { Component, type ReactNode, type RefObject } from "react";

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

const FADE = { duration: 120, easing: "ease-out" };
const LIGHT = { duration: 480, easing: "ease-in-out" };

/** A damped spring as a CSS easing: a slight bounce, at rest at the end of its duration. */
function springEasing(damping: number): string {
  const speed = 5.5 / damping;
  const damped = speed * Math.sqrt(1 - damping ** 2);
  const points = Array.from({ length: 33 }, (_, index) => {
    const time = index / 32;
    const swing = Math.cos(damped * time) + ((damping * speed) / damped) * Math.sin(damped * time);
    return index === 32 ? 1 : Number((1 - Math.exp(-damping * speed * time) * swing).toFixed(4));
  });
  return `linear(${points.join(", ")})`;
}

const MOVES: Record<Exclude<MotionStyle, "off">, { duration: number; easing: string }> = {
  snappy: { duration: 160, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" },
  natural: { duration: 340, easing: springEasing(0.8) },
};
const NONE = { duration: 0, easing: "linear" };

// Off until the settings are applied, so nothing moves before the first paint.
let style: MotionStyle = "off";

export function isMotionReduced(view: Window = window): boolean {
  return (
    view.document.documentElement.dataset.motion === "off" ||
    view.matchMedia(REDUCED_MOTION).matches
  );
}

/** "move" for a change of place or size, "fade" for what appears or disappears, "light" over text. */
type MotionKind = "move" | "fade" | "light";

export function timingOf(kind: MotionKind, chosen: MotionStyle) {
  if (chosen === "off") return NONE;
  if (kind === "light") return LIGHT;
  return kind === "fade" ? FADE : MOVES[chosen];
}

export function motionTiming(kind: MotionKind, view: Window = window) {
  return timingOf(kind, isMotionReduced(view) ? "off" : style);
}

/** Publishes the one definition of movement to CSS: `motion-move`, `motion-fade` and variants. */
export function applyMotionStyle(root: HTMLElement, next: MotionStyle): void {
  style = next;
  const move = next === "off" ? NONE : MOVES[next];
  root.dataset.motion = next;
  root.style.setProperty("--motion-move", `${move.duration}ms`);
  root.style.setProperty("--motion-move-ease", move.easing);
  root.style.setProperty("--motion-fade", `${next === "off" ? 0 : FADE.duration}ms`);
  root.style.setProperty("--motion-fade-ease", FADE.easing);
}

const GLIDE_ID = "fox-glide";

function stopGlide(element: Element) {
  for (const animation of element.getAnimations()) {
    if (animation.id === GLIDE_ID) animation.cancel();
  }
}

/** Moves an element on the compositor from an offset to the place its layout already has. */
export function glideFrom(
  element: HTMLElement,
  {
    x = 0,
    y = 0,
    fade = false,
    from,
  }: { x?: number; y?: number; fade?: boolean | undefined; from?: DOMRect | undefined },
): Animation | null {
  stopGlide(element);
  const timing = motionTiming("move", element.ownerDocument.defaultView ?? window);
  const { offsetWidth, offsetHeight } = element;
  const scale =
    from === undefined || offsetWidth === 0 || offsetHeight === 0
      ? ""
      : ` scale(${from.width / offsetWidth}, ${from.height / offsetHeight})`;
  if (timing.duration === 0) return null;
  if (Math.abs(x) < 0.5 && Math.abs(y) < 0.5 && !fade && scale === "") return null;
  const animation = element.animate(
    [
      {
        transform: `translate3d(${x}px, ${y}px, 0)${scale}`,
        ...(scale === "" ? {} : { transformOrigin: "0 0" }),
        ...(fade ? { opacity: 0 } : {}),
      },
      {
        transform: `translate3d(0, 0, 0)${scale === "" ? "" : " scale(1, 1)"}`,
        ...(scale === "" ? {} : { transformOrigin: "0 0" }),
        ...(fade ? { opacity: 1 } : {}),
      },
    ],
    timing,
  );
  animation.id = GLIDE_ID;
  return animation;
}

/** Slides an element out of its place. It stays there until the caller removes it. */
export function glideAway(element: HTMLElement, { x = 0, y = 0 }: { x?: number; y?: number }) {
  const start = getComputedStyle(element).transform;
  stopGlide(element);
  const timing = motionTiming("move", element.ownerDocument.defaultView ?? window);
  if (timing.duration === 0) return null;
  const animation = element.animate(
    [
      { transform: start === "none" ? "translate3d(0, 0, 0)" : start },
      { transform: `translate3d(${x}px, ${y}px, 0)` },
    ],
    { ...timing, fill: "forwards" },
  );
  animation.id = GLIDE_ID;
  return animation;
}

/** "scroll" keeps the end of a scrolled list in place while the list shows its end. */
type Anchor = "start" | "center" | "end" | "scroll";
/** "appear" fades in and leaves at once, for what its neighbours glide over. */
type Entry = "edge" | "fade" | "appear";

interface Place {
  readonly rect: DOMRect;
  readonly key: string | undefined;
  /** Where its text starts, which moves less than the element while a column stays centered. */
  readonly left: number;
  readonly y: string | undefined;
  readonly hidden: boolean;
  readonly parent: HTMLElement | null;
}

/**
 * Marks an element that glides when a `GlideScope` around it changes its layout. The anchor is the
 * part of its content that keeps its place in the element. `resize` is for plain fills without text.
 */
export const glideProps = (
  key: string,
  options: {
    /** Selects the column of text inside. */
    lane?: string;
    y?: Anchor;
    entry?: Entry;
    resize?: boolean;
    /** Laid out but not shown. It leaves and enters like an element that is removed and added. */
    hidden?: boolean;
  } = {},
) => ({
  "data-glide": key,
  "data-glide-lane": options.lane,
  "data-glide-y": options.y,
  "data-glide-entry": options.entry,
  "data-glide-resize": options.resize || undefined,
  "data-glide-hidden": options.hidden,
});

function laneOf(element: HTMLElement): Element {
  const { glideLane } = element.dataset;
  return (glideLane && element.querySelector(glideLane)) || element;
}

function anchorY(element: HTMLElement): string | undefined {
  const { glideY } = element.dataset;
  if (glideY !== "scroll") return glideY;
  const list = element.querySelector(".messages-timeline-scroll");
  if (list === null) return "end";
  return list.scrollHeight - list.scrollTop - list.clientHeight < 2 ? "end" : "start";
}

const along = (start: number, size: number, anchor: string | undefined) =>
  start + (anchor === "end" ? size : anchor === "center" ? size / 2 : 0);

function placesOf(root: HTMLElement, select: string): Map<HTMLElement, Place> {
  return new Map(
    Array.from(root.querySelectorAll<HTMLElement>(select), (element) => [
      element,
      {
        rect: element.getBoundingClientRect(),
        key: element.dataset.glide,
        left: laneOf(element).getBoundingClientRect().left,
        y: anchorY(element),
        hidden: element.dataset.glideHidden === "true",
        parent: element.parentElement,
      },
    ]),
  );
}

/** The way out of `bounds` for a pane: down when it has the full width, else to the side. */
function edgeOffset(rect: DOMRect, bounds: DOMRect) {
  if (rect.width >= bounds.width - 2) return { x: 0, y: bounds.bottom - rect.top };
  return rect.left - bounds.left < bounds.right - rect.right
    ? { x: bounds.left - rect.right, y: 0 }
    : { x: bounds.right - rect.left, y: 0 };
}

/** Shows a removed element for the time it needs to leave. It takes no input and has no owner. */
function showLeaving(element: HTMLElement, { rect, parent }: Place, bounds: DOMRect) {
  if (parent === null || !parent.isConnected || rect.width === 0) return;
  // A frame loads again when it is attached again.
  if (element.querySelector("iframe, webview") !== null) return;
  const origin = parent.getBoundingClientRect();
  const inline = element.getAttribute("style");
  element.inert = true;
  element.setAttribute("aria-hidden", "true");
  Object.assign(element.style, {
    position: "absolute",
    inset: "auto",
    left: `${rect.left - origin.left + parent.scrollLeft}px`,
    top: `${rect.top - origin.top + parent.scrollTop}px`,
    width: `${rect.width}px`,
    height: `${rect.height}px`,
    margin: "0",
    transform: "none",
    pointerEvents: "none",
  });
  parent.append(element);
  const view = element.ownerDocument.defaultView ?? window;
  const animation =
    element.dataset.glideEntry === "edge"
      ? glideAway(element, edgeOffset(rect, bounds))
      : element.animate([{ opacity: 1 }, { opacity: 0 }], {
          ...motionTiming("fade", view),
          fill: "forwards",
        });
  const remove = () => {
    // A layout that takes the element back in the meantime owns its styles again.
    if (!element.inert) return;
    element.remove();
    if (inline === null) element.removeAttribute("style");
    else element.setAttribute("style", inline);
  };
  if (animation === null) remove();
  else void animation.finished.then(remove, remove);
}

interface GlideScopeProps {
  readonly root: RefObject<HTMLElement | null>;
  /** Which marked elements this scope moves. */
  readonly select: string;
  /** The layout. Elements glide when it changes, and only then. */
  readonly layout: string;
  /** What the layout belongs to. A different page shows its layout at once. */
  readonly page?: string | null;
  readonly children?: ReactNode;
}

/**
 * Lays out once, then moves: reads the marked elements right before a commit that changes
 * `layout`, and after it glides each from where it was drawn, a running glide included.
 */
export class GlideScope extends Component<GlideScopeProps> {
  override getSnapshotBeforeUpdate(previous: GlideScopeProps) {
    const root = this.props.root.current;
    if (
      root === null ||
      previous.layout === this.props.layout ||
      previous.page !== this.props.page ||
      motionTiming("move", root.ownerDocument.defaultView ?? window).duration === 0
    ) {
      return null;
    }
    return placesOf(root, this.props.select);
  }

  override componentDidUpdate(
    _previous: GlideScopeProps,
    _state: unknown,
    before: Map<HTMLElement, Place> | null,
  ) {
    const root = this.props.root.current;
    if (root === null || before === null) return;
    for (const element of before.keys()) stopGlide(element);
    const bounds = root.getBoundingClientRect();
    const after = placesOf(root, this.props.select);
    const byKey = new Map([...before.values()].map((place) => [place.key, place]));
    const keys = new Set([...after.values()].map((place) => place.key));
    const moves = new Map<HTMLElement, { x: number; y: number; fade?: boolean; from?: DOMRect }>();
    for (const [element, { rect, key, left, hidden }] of after) {
      const place = before.get(element) ?? byKey.get(key);
      const from = place?.hidden ? undefined : place?.rect;
      if (hidden) {
        if (from !== undefined && from.width > 0) glideAway(element, edgeOffset(from, bounds));
        continue;
      }
      if (rect.width === 0) continue;
      if (from === undefined || from.width === 0) {
        const { glideEntry } = element.dataset;
        if (glideEntry === "edge") moves.set(element, edgeOffset(rect, bounds));
        else if (glideEntry !== undefined) moves.set(element, { x: 0, y: 0, fade: true });
        continue;
      }
      moves.set(element, {
        x: place!.left - left,
        y: along(from.top, from.height, place?.y) - along(rect.top, rect.height, place?.y),
        ...(element.dataset.glideResize === undefined ? {} : { from }),
      });
    }
    for (const [element, move] of moves) {
      // A marked element inside another moves with it.
      const outer = moves.get(
        element.parentElement?.closest<HTMLElement>("[data-glide]") ?? element,
      );
      const x = move.x - (outer === undefined || outer === move ? 0 : outer.x);
      const y = move.y - (outer === undefined || outer === move ? 0 : outer.y);
      glideFrom(element, { x, y, fade: move.fade, from: move.from });
    }
    for (const [element, place] of before) {
      if (element.isConnected || keys.has(place.key)) continue;
      const { glideEntry } = element.dataset;
      if (glideEntry === "edge" || glideEntry === "fade") showLeaving(element, place, bounds);
    }
  }

  override render() {
    return this.props.children ?? null;
  }
}

/** For a page of one list with a panel at its side. */
export const SIDE_PANEL_GLIDES = '[data-glide="content"], [data-glide="side-panel"]';
