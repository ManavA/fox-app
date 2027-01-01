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
import { COMPOSER } from "./features";
import { type Box, placeCard } from "./tour.logic";

const LOOK_AGAIN_MS = 250;
/** The bar with the tabs and buttons. */
const TOP_BAR = 44;
/** The heading, the message box and open menus: the card never lies on these. */
const KEEP_FREE = [
  "h1",
  COMPOSER,
  "[data-new-project-form]",
  "[data-tour-free]",
  "[data-plan-id]",
  ...["menu", "popover", "select", "combobox"].map((kind) => `[data-slot="${kind}-popup"]`),
].join(", ");
/** Pages that open in a window of their own are not questions. */
const ASKS_FIRST =
  '[data-slot="dialog-popup"]:not([data-app-modal]), [data-slot="command-dialog-popup"]';

/** What Escape closes before it reaches the walk. */
const ON_TOP = [
  ASKS_FIRST,
  ...["menu", "popover", "select", "combobox"].map((kind) => `[data-slot="${kind}-popup"]`),
].join(", ");

/** On a phone the side menu lies over the page. */
const SIDE_MENU = '[data-mobile="true"][data-open]';

const boxOf = (element: Element): Box => {
  const { left, top, width, height } = element.getBoundingClientRect();
  return { left, top, width, height };
};
/** What is left of it in the lists and windows around it, which scroll. */
export const visibleBoxOf = (element: Element): Box => {
  const box = boxOf(element);
  let { left, top } = box;
  let right = left + box.width;
  let bottom = top + box.height;
  for (let around = element.parentElement; around !== null; around = around.parentElement) {
    if (around === document.body || getComputedStyle(around).overflow === "visible") continue;
    const edge = around.getBoundingClientRect();
    left = Math.max(left, edge.left);
    top = Math.max(top, edge.top);
    right = Math.min(right, edge.right);
    bottom = Math.min(bottom, edge.bottom);
  }
  return { left, top, width: right - left, height: bottom - top };
};
const isShown = ({ width, height }: Box) => width > 0 && height > 0;

export const findTarget = (selector: string | undefined): HTMLElement | null =>
  selector
    ? ([...document.querySelectorAll<HTMLElement>(selector)].find(
        (element) => element.closest("[inert], [hidden]") === null && isShown(boxOf(element)),
      ) ?? null)
    : null;

export interface Seen {
  /** Empty while its list has scrolled it away. */
  readonly target: Box | null;
  /** The name of the marked control. */
  readonly mark: string | null;
  /** Null shows a bar at the lower edge. */
  readonly place: Pick<Box, "left" | "top"> | null;
  readonly isCovered: boolean;
  readonly isTargetCovered: boolean;
}

/** Follows the control that the step is about, and sees what opened on the page. */
export function useSeen(
  selector: string | undefined,
  /** An answer fills the page, so only a bar beside it covers nothing. */
  staysBar: boolean,
  card: RefObject<HTMLElement | null>,
  onLook?: () => void,
) {
  const [seen, setSeen] = useState<Seen | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- panes, menus and controls move without telling anyone, so the open card looks for them
  useLayoutEffect(() => {
    let marked: HTMLElement | null = null;
    let place: Seen["place"] = null;
    // Things move while a pane opens, so one look without a free place says little.
    let looksWithoutPlace = 0;
    let isBar = staysBar;
    const look = () => {
      const element = findTarget(selector);
      if (element !== marked) {
        marked?.removeAttribute("data-tour-target");
        element?.setAttribute("data-tour-target", "");
        if (element && (element.closest("[data-app-modal]") || !isShown(visibleBoxOf(element))))
          element.scrollIntoView({ block: "center" });
        marked = element;
      }
      onLook?.();
      const target = element && visibleBoxOf(element);
      if (card.current === null) return;
      if (!isBar) {
        const free = placeCard(
          boxOf(card.current),
          { width: window.innerWidth, height: window.innerHeight },
          target && isShown(target) ? target : null,
          [
            ...[...document.querySelectorAll(KEEP_FREE)]
              .filter((other) => other !== element)
              .map(boxOf)
              .filter(isShown),
            { left: 0, top: 0, width: window.innerWidth, height: TOP_BAR },
          ],
          place,
        );
        looksWithoutPlace = free === null ? looksWithoutPlace + 1 : 0;
        isBar = looksWithoutPlace > 2;
        place = isBar ? null : (free ?? place);
      }
      const isTargetCovered = findTarget(SIDE_MENU) !== null;
      const isCovered =
        findTarget(ASKS_FIRST) !== null || (!isBar && (place === null || isTargetCovered));
      const mark = element?.dataset.tour ?? null;
      const next: Seen = { target, mark, place, isCovered, isTargetCovered };
      setSeen((last) => (JSON.stringify(last) === JSON.stringify(next) ? last : next));
      document.documentElement.style.setProperty(
        "--tour-bar",
        isBar ? `${card.current.offsetHeight}px` : "0px",
      );
    };
    const lookAfresh = () => {
      isBar = staysBar;
      looksWithoutPlace = 0;
      look();
    };
    look();
    const timer = window.setInterval(look, LOOK_AGAIN_MS);
    window.addEventListener("resize", lookAfresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("resize", lookAfresh);
      marked?.removeAttribute("data-tour-target");
      document.documentElement.style.removeProperty("--tour-bar");
    };
  }, [card, selector, staysBar, onLook]);
  return seen;
}

export interface CardAction {
  readonly label: string;
  readonly run: () => unknown;
}

/** Escape leaves the walk, unless something on top of the page closes first or a terminal has the keys. */
function useEscape(leave: () => void, isHidden: boolean) {
  const onKey = useStableCallback((event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.isComposing || event.repeat || isHidden) return;
    if (document.querySelector(ON_TOP) !== null || isTerminalFocused()) return;
    event.preventDefault();
    event.stopPropagation();
    leave();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the focus is in the page, not in the card, so the key is heard on the window
  useEffect(() => {
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  }, [onKey]);
}

/** A small card beside the real control, or a bar at the lower edge. */
export function GuideFrame({
  card,
  seen,
  label,
  count,
  title,
  text,
  actions,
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
  readonly next: (CardAction & { readonly isMain: boolean }) | null;
  readonly leave: CardAction;
  readonly children?: ReactNode;
}) {
  const gt = useGT();
  const [isBusy, setIsBusy] = useState(false);
  const isSearching = useCommandPaletteStore((state) => state.open);
  const isBar = seen?.place === null && !seen.isCovered;
  const isHidden = isSearching || seen === null || seen.isCovered;
  useEscape(() => void leave.run(), isHidden);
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
  return (
    <>
      {seen?.target && isShown(seen.target) && !isHidden && !seen.isTargetCovered ? (
        <div
          aria-hidden
          className="pointer-events-none fixed z-[60] rounded-lg bg-primary/15"
          style={seen.target}
        />
      ) : null}
      <section
        ref={card}
        {...workspaceAreaProps("tour", 6, label)}
        className={cn(
          "fixed z-[70] bg-popover text-popover-foreground outline-none [-webkit-app-region:no-drag]",
          isBar
            ? "inset-x-0 bottom-0 flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2"
            : "w-80 max-w-[calc(100vw-1.5rem)] rounded-xl p-4 shadow-lg",
        )}
        style={{ ...seen?.place, visibility: isHidden ? "hidden" : "visible" }}
      >
        <div aria-live="polite" className={cn("space-y-1", isBar && "min-w-64 flex-1")}>
          {count === null ? null : (
            <p className="text-xs text-muted-foreground tabular-nums">
              {gt`${{ number: count.number }} of ${{ total: count.total }}`}
            </p>
          )}
          <h2 className="text-sm font-medium">{title}</h2>
          {text === null ? null : (
            <div className="space-y-1 text-sm text-pretty text-muted-foreground">{text}</div>
          )}
        </div>
        <div className={cn("flex flex-wrap items-center gap-1", !isBar && "mt-3")}>
          {actions.map((action, index) => (
            <Button
              key={action.label}
              size="sm"
              variant={index === 0 ? "default" : next === null ? "outline" : "ghost"}
              disabled={isBusy}
              onClick={() => run(action.run)}
            >
              {action.label}
            </Button>
          ))}
          {next === null ? null : (
            <Button
              size="sm"
              variant={next.isMain ? "default" : "ghost"}
              disabled={isBusy}
              onClick={() => run(next.run)}
            >
              {next.label}
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost-muted"
            className="ms-auto"
            onClick={() => void leave.run()}
          >
            {leave.label}
          </Button>
        </div>
        {children}
      </section>
    </>
  );
}
