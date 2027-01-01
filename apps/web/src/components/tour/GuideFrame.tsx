import { useGT } from "gt-react";
import {
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { useCommandPaletteStore } from "../../commandPaletteStore";
import { useStableCallback } from "../../hooks/useStableCallback";
import { isTerminalFocused } from "../../lib/terminalFocus";
import { cn } from "../../lib/utils";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { Button } from "../ui/button";
import { CHANGED_FILE, COMPOSER, tourMark } from "./features";
import { type Box, placeGuide, type Pointer, pointerOf, roomBeside } from "./tour.logic";

const LOOK_AGAIN_MS = 250;
/** The bar with the tabs and buttons. */
const TOP_BAR = 44;
const POPUPS = ["menu", "popover", "select", "combobox"]
  .map((kind) => `[data-slot="${kind}-popup"]`)
  .join(", ");
/** The card keeps off these while that leaves it near its control. */
const KEEP_FREE = `h1, diffs-container, [data-new-project-form], [data-plan-id]`;
/** Pages that open in a window of their own are not questions. */
const ASKS_FIRST =
  '[data-slot="dialog-popup"]:not([data-app-modal]), [data-slot="command-dialog-popup"]';

/** What Escape closes before it reaches the walk. */
const ON_TOP = `${ASKS_FIRST}, ${POPUPS}`;

/** On a phone the side menu lies over the page. */
const SIDE_MENU = '[data-mobile="true"][data-open]';

const boxOf = (element: Element): Box => {
  const { left, top, width, height } = element.getBoundingClientRect();
  return { left, top, width, height };
};
/** What is left of it in the lists and windows around it, which scroll. */
export const visibleBoxOf = (element: Element): Box => {
  const box = boxOf(element);
  let left = Math.max(0, box.left);
  let top = Math.max(0, box.top);
  let right = Math.min(window.innerWidth, box.left + box.width);
  let bottom = Math.min(window.innerHeight, box.top + box.height);
  // A fixed layer lies over the page, so what is around it does not cut it off.
  let isFixed = getComputedStyle(element).position === "fixed";
  for (
    let around = element.parentElement;
    around !== null && !isFixed;
    around = around.parentElement
  ) {
    const { overflow, position } = getComputedStyle(around);
    isFixed = position === "fixed";
    if (around === document.body || overflow === "visible") continue;
    const edge = around.getBoundingClientRect();
    left = Math.max(left, edge.left);
    top = Math.max(top, edge.top);
    right = Math.min(right, edge.right);
    bottom = Math.min(bottom, edge.bottom);
  }
  return { left, top, width: right - left, height: bottom - top };
};
const isShown = ({ width, height }: Box) => width > 0 && height > 0;

/** A page in a window of its own hides what is behind it. */
const pageWindow = () =>
  [...document.querySelectorAll<HTMLElement>("[data-app-modal]")].find((window) =>
    isShown(boxOf(window)),
  ) ?? null;

/** A pane or a page that lies over it. */
const isCovered = (element: HTMLElement) => {
  const { left, top, width, height } = visibleBoxOf(element);
  const upper = document.elementFromPoint(left + width / 2, top + height / 2);
  return (
    upper !== null &&
    !upper.contains(element) &&
    !element.contains(upper) &&
    upper.closest(`[data-workspace-area="tour"], ${POPUPS}`) === null
  );
};

/** The first of these that is in sight, or else the first that the page has. */
export function findTarget(selectors: string | undefined): HTMLElement | null {
  const there = (selectors?.split(", ") ?? []).flatMap((selector) =>
    [...document.querySelectorAll<HTMLElement>(selector)].filter(
      (element) => element.closest("[inert], [hidden]") === null && isShown(boxOf(element)),
    ),
  );
  return (
    there.find((element) => isShown(visibleBoxOf(element)) && !isCovered(element)) ??
    there[0] ??
    null
  );
}

/** Something was typed there, so its results are below it. */
export const isSearchingInSidebar = () => {
  const field = document.querySelector<HTMLInputElement>(`${tourMark("search")} input`);
  return field !== null && field === document.activeElement && field.value !== "";
};

const RING = 6;
/** The control with room for its ring, which stays inside the window. */
const spotOf = ({ left, top, width, height }: Box): Box => {
  const from = { left: Math.max(RING, left - RING), top: Math.max(RING, top - RING) };
  return {
    ...from,
    width: Math.min(window.innerWidth - RING, left + width + RING) - from.left,
    height: Math.min(window.innerHeight - RING, top + height + RING) - from.top,
  };
};

export interface Seen {
  /** Empty while its list has scrolled it away. */
  readonly target: Box | null;
  /** What is lit. Null while nothing of the control is in sight. */
  readonly spot: Box | null;
  /** The name of the marked control. */
  readonly mark: string | null;
  readonly place: Pick<Box, "left" | "top">;
  readonly pointer: Pointer | null;
  readonly isCovered: boolean;
  /** A menu is open over the page, and must not be dimmed. */
  readonly hasMenu: boolean;
}

/** Follows the control that the step is about, and sees what opened on the page. */
export function useSeen(
  selector: string | undefined,
  card: RefObject<HTMLElement | null>,
  onLook?: () => void,
) {
  const [seen, setSeen] = useState<Seen | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- panes, menus and controls move without telling anyone, so the open card looks for them
  useLayoutEffect(() => {
    let marked: HTMLElement | null = null;
    let place: Seen["place"] | null = null;
    let lastSpot = "";
    const look = () => {
      const element = findTarget(selector);
      if (element !== marked) {
        marked?.removeAttribute("data-tour-target");
        element?.setAttribute("data-tour-target", "");
        if (element && (element.closest("[data-app-modal]") || !isShown(visibleBoxOf(element))))
          element.scrollIntoView({ block: "center" });
        marked = element;
        place = null;
      }
      onLook?.();
      if (card.current === null) return;
      const target = element && visibleBoxOf(element);
      const page = pageWindow() ?? document;
      const view = { width: window.innerWidth, height: window.innerHeight };
      const size = boxOf(card.current);
      const message = [...page.querySelectorAll(COMPOSER)].map(visibleBoxOf).filter(isShown);
      const spot =
        target && isShown(target) ? roomBeside(size, view, spotOf(target), message) : null;
      const spotNow = JSON.stringify(spot);
      if (spotNow !== lastSpot) place = null;
      lastSpot = spotNow;
      const boxesOf = (root: ParentNode, selectors: string) =>
        [...root.querySelectorAll(selectors)]
          .filter((other) => element === null || !(other === element || other.contains(element)))
          .map(visibleBoxOf)
          .filter(isShown);
      place = placeGuide({
        card: size,
        view,
        target: spot,
        message: [...message, ...boxesOf(document, `${POPUPS}, [data-tour-free]`)],
        others: [
          ...boxesOf(page, KEEP_FREE),
          { left: 0, top: 0, width: view.width, height: TOP_BAR },
        ],
        present: place,
      });
      const sideMenu = findTarget(SIDE_MENU);
      const next: Seen = {
        target,
        spot,
        mark:
          element === null
            ? null
            : (element.dataset.tour ?? (element.matches(CHANGED_FILE) ? "file" : null)),
        place,
        pointer: spot && pointerOf({ ...size, ...place }, spot),
        isCovered:
          findTarget(ASKS_FIRST) !== null ||
          isSearchingInSidebar() ||
          (spot !== null && element !== null && isCovered(element)) ||
          (sideMenu !== null && !sideMenu.contains(element)),
        hasMenu: findTarget(POPUPS) !== null,
      };
      setSeen((last) => (JSON.stringify(last) === JSON.stringify(next) ? last : next));
    };
    const lookAfresh = () => {
      place = null;
      look();
    };
    look();
    const timer = window.setInterval(look, LOOK_AGAIN_MS);
    window.addEventListener("resize", lookAfresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("resize", lookAfresh);
      marked?.removeAttribute("data-tour-target");
    };
  }, [card, selector, onLook]);
  return seen;
}

export interface CardAction {
  readonly label: string;
  readonly run: () => unknown;
}

/**
 * Escape leaves the walk, unless something on top of the page closes first or a terminal has the
 * keys. Return presses the main button and the arrows go through the steps, while no field or button
 * of the page has the focus.
 */
function useKeys(
  { leave, main, next, back }: Record<"leave" | "main" | "next" | "back", (() => void) | null>,
  card: RefObject<HTMLElement | null>,
  isHidden: boolean,
) {
  const onKey = useStableCallback((event: KeyboardEvent) => {
    if (event.isComposing || event.repeat || isHidden || event.defaultPrevented) return;
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const focused = document.activeElement as HTMLElement | null;
    const isButton = focused !== null && focused.tabIndex >= 0;
    const isFree = !isButton || card.current?.contains(focused) === true;
    const go =
      event.key === "Escape"
        ? leave
        : event.key === "Enter" && !isButton
          ? main
          : event.key === "ArrowRight" && isFree
            ? next
            : event.key === "ArrowLeft" && isFree
              ? back
              : null;
    if (go === null) return;
    if (document.querySelector(ON_TOP) !== null || isTerminalFocused()) return;
    event.preventDefault();
    event.stopPropagation();
    go();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the focus is in the page, not in the card, so the key is heard on the window
  useEffect(() => {
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  }, [onKey]);
}

const POINTER_SIDE: Record<Pointer["side"], string> = {
  left: "-left-1.5 -translate-y-1/2",
  right: "-right-1.5 -translate-y-1/2",
  top: "-top-1.5 -translate-x-1/2",
  bottom: "-bottom-1.5 -translate-x-1/2",
};

/** The lit control, and a card beside it that points to it. */
export function GuideFrame({
  card,
  seen,
  label,
  count,
  title,
  text,
  actions,
  back,
  next,
  leave,
  children,
}: {
  readonly card: RefObject<HTMLElement | null>;
  readonly seen: Seen | null;
  readonly label: string;
  readonly count: { readonly number: number; readonly total: number } | null;
  readonly title: string;
  readonly text: ReactNode;
  readonly actions: ReadonlyArray<CardAction>;
  readonly back: CardAction | null;
  readonly next: (CardAction & { readonly isMain: boolean }) | null;
  readonly leave: CardAction;
  readonly children?: ReactNode;
}) {
  const gt = useGT();
  const [isBusy, setIsBusy] = useState(false);
  const isSearching = useCommandPaletteStore((state) => state.open);
  const isHidden = isSearching || seen === null || seen.isCovered;
  const isHere = useRef(true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- an action can take the person to another step, whose card is a new one
  useEffect(() => {
    isHere.current = true;
    return () => {
      isHere.current = false;
    };
  }, []);
  const run = (action: () => unknown) => {
    setIsBusy(true);
    void Promise.resolve(action()).finally(() => {
      if (isHere.current) setIsBusy(false);
    });
  };
  const main = actions[0] ?? (next?.isMain ? next : undefined);
  useKeys(
    {
      leave: () => void leave.run(),
      main: main === undefined || isBusy ? null : () => run(main.run),
      next: next === null || isBusy ? null : () => run(next.run),
      back: back === null || isBusy ? null : () => run(back.run),
    },
    card,
    isHidden,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the button that led here is gone, so the keys would reach nothing
  useEffect(() => {
    if (!isHidden && document.activeElement === document.body)
      card.current?.focus({ preventScroll: true });
  }, [card, isHidden]);
  const spot = isHidden || seen.hasMenu ? null : seen.spot;
  const pointer = spot && seen?.pointer;
  return (
    <>
      {spot ? (
        <div key={seen?.mark} aria-hidden data-tour-spot className="tour-spot" style={spot} />
      ) : null}
      <section
        ref={card}
        {...workspaceAreaProps("tour", 6, label)}
        className="fixed z-[70] w-88 max-w-[calc(100vw-1.5rem)] rounded-xl border bg-popover p-4 text-popover-foreground shadow-xl outline-none [-webkit-app-region:no-drag]"
        style={{ ...seen?.place, visibility: isHidden ? "hidden" : "visible" }}
      >
        {pointer ? (
          <div
            aria-hidden
            data-tour-pointer
            className={cn("absolute size-3 rotate-45 bg-popover", POINTER_SIDE[pointer.side])}
            style={
              pointer.side === "left" || pointer.side === "right"
                ? { top: pointer.at }
                : { left: pointer.at }
            }
          />
        ) : null}
        <div aria-live="polite" className="space-y-1.5">
          {count === null ? null : (
            <p className="text-sm tabular-nums">
              {gt`${{ number: count.number }} of ${{ total: count.total }}`}
            </p>
          )}
          <h2 className="text-lg/6 font-semibold text-balance">{title}</h2>
          {text === null ? null : <div className="text-base/6 text-pretty">{text}</div>}
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-1.5">
          {actions.map((action, index) => (
            <Button
              key={action.label}
              size="sm"
              variant={index === 0 ? "default" : "outline"}
              disabled={isBusy}
              onClick={() => run(action.run)}
            >
              {action.label}
            </Button>
          ))}
          {back === null ? null : (
            <Button size="sm" variant="outline" disabled={isBusy} onClick={() => run(back.run)}>
              {back.label}
            </Button>
          )}
          {next === null ? null : (
            <Button
              size="sm"
              variant={next.isMain ? "default" : "outline"}
              disabled={isBusy}
              onClick={() => run(next.run)}
            >
              {next.label}
            </Button>
          )}
          <Button size="sm" variant="ghost" className="ms-auto" onClick={() => void leave.run()}>
            {leave.label}
          </Button>
        </div>
        {children}
      </section>
    </>
  );
}
