import { Dialog as Primitive } from "@base-ui/react/dialog";
import { useLayoutEffect, useRef, useState, type PointerEvent, type RefObject } from "react";
import { useGT } from "gt-react";
import { XIcon } from "lucide-react";
import { isElementOfAnyWindow } from "~/lib/ownerWindow";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useNativeTitlebarHeight } from "~/lib/windowControlsOverlay";
import { cn } from "~/lib/utils";
import { Button } from "./button";
import { usePortalContainer } from "./portal-container";

type Frame = { x: number; y: number; width: number; height: number };
type View = { width: number; height: number };
type Area = { left: number; top: number; right: number; bottom: number };
type Gesture = { frame: Frame; x: number; y: number; edge: string; next?: Frame };
const resizeEdges = [
  ["n", "inset-x-2 top-0 h-2 cursor-ns-resize"],
  ["s", "inset-x-2 bottom-0 h-2 cursor-ns-resize"],
  ["w", "inset-y-2 left-0 w-2 cursor-ew-resize"],
  ["e", "inset-y-2 right-0 w-2 cursor-ew-resize"],
  ["nw", "left-0 top-0 size-3 cursor-nwse-resize"],
  ["ne", "right-0 top-0 size-3 cursor-nesw-resize"],
  ["sw", "left-0 bottom-0 size-3 cursor-nesw-resize"],
  ["se", "right-0 bottom-0 size-3 cursor-nwse-resize"],
] as const;

const windowStacks = new WeakMap<Document, HTMLDivElement[]>();
function raiseWindow(element: HTMLDivElement) {
  const stack = (windowStacks.get(element.ownerDocument) ?? []).filter(
    (entry) => entry !== element && entry.isConnected,
  );
  stack.push(element);
  windowStacks.set(element.ownerDocument, stack);
  stack.forEach((entry, index) => {
    entry.style.zIndex = String(index === stack.length - 1 ? 50 : 49);
  });
}

export function focusWorkWindow(windowId: string, doc: Document = document): boolean {
  const element = doc.querySelector<HTMLDivElement>(
    `[data-work-window="${CSS.escape(windowId)}"][data-open]`,
  );
  if (!element) return false;
  raiseWindow(element);
  element.focus({ preventScroll: true });
  return true;
}

function readFrame(view: Window, key: string): Frame | null {
  try {
    const frame = JSON.parse(view.localStorage.getItem(key) ?? "null") as Frame | null;
    return frame &&
      [frame.x, frame.y, frame.width, frame.height].every(Number.isFinite) &&
      frame.width > 0 &&
      frame.height > 0
      ? frame
      : null;
  } catch {
    return null;
  }
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max));

export function WorkWindow({
  windowId,
  initialWidth = 760,
  initialHeight = 640,
  children,
  className,
  showCloseButton,
  windowRef,
  minimized = false,
  area,
  ...props
}: Primitive.Popup.Props & {
  windowId: string;
  initialWidth?: number;
  initialHeight?: number;
  showCloseButton?: boolean;
  minimized?: boolean;
  /** The part of the page the window stays in, so that what is beside it can be clicked. */
  area?: Area | undefined;
  windowRef?: RefObject<HTMLDivElement | null>;
}) {
  const gt = useGT();
  const container = usePortalContainer();
  const view = container?.ownerDocument.defaultView ?? window;
  const titlebarHeight = useNativeTitlebarHeight();
  const top = Math.max(8, titlebarHeight, area === undefined ? 0 : area.top + 4);
  const storageKey = `t3code:work-window:${windowId}`;
  const readView = (): View => ({ width: view.innerWidth, height: view.innerHeight });
  const [viewport, setViewport] = useState(readView);
  const [frame, setFrame] = useState(() => readFrame(view, storageKey));
  const [large, setLarge] = useState(false);
  const popup = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const attachWindow = useStableCallback((element: HTMLDivElement | null) => {
    popup.current = element;
    if (windowRef) windowRef.current = element;
    if (element) raiseWindow(element);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks the owning native or browser window's bounds
  useLayoutEffect(() => {
    const resize = () => setViewport({ width: view.innerWidth, height: view.innerHeight });
    view.addEventListener("resize", resize);
    return () => view.removeEventListener("resize", resize);
  }, [view]);

  const small = viewport.width < 640 || viewport.height < 420;
  const left = (area?.left ?? 0) + 8;
  const right = (area?.right ?? viewport.width) - 8;
  const maxWidth = Math.max(0, right - left);
  const maxHeight = Math.max(0, viewport.height - top - 8);
  const minWidth = Math.min(360, maxWidth);
  const minHeight = Math.min(240, maxHeight);
  const width = clamp(frame?.width ?? initialWidth, minWidth, maxWidth);
  const height = clamp(frame?.height ?? initialHeight, minHeight, maxHeight);
  const normal = {
    x: clamp(frame?.x ?? (left + right - width) / 2, left, right - width),
    y: clamp(frame?.y ?? (viewport.height + top - height) / 2, top, viewport.height - height - 8),
    width,
    height,
  };
  const bounds = small
    ? {
        x: 0,
        y: titlebarHeight,
        width: viewport.width,
        height: Math.max(0, viewport.height - titlebarHeight),
      }
    : large
      ? { x: left, y: top, width: maxWidth, height: maxHeight }
      : normal;

  function begin(event: PointerEvent<HTMLDivElement>) {
    if (!isElementOfAnyWindow(event.target) || !event.currentTarget.contains(event.target)) return;
    raiseWindow(event.currentTarget);
    if (event.button !== 0 || small || large) return;
    const edge = event.target.closest<HTMLElement>("[data-window-edge]")?.dataset.windowEdge;
    if (!edge && !isTitlebar(event.target)) return;
    gesture.current = { frame: bounds, x: event.clientX, y: event.clientY, edge: edge ?? "" };
    event.target.setPointerCapture(event.pointerId);
    if (edge) event.preventDefault();
  }

  function move(event: PointerEvent<HTMLDivElement>) {
    const start = gesture.current;
    if (start === null) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (!start.next && Math.abs(dx) + Math.abs(dy) < 4) return;
    const base = start.frame;
    const edge = start.edge;
    const baseRight = base.x + base.width;
    const bottom = base.y + base.height;
    const x = edge.includes("w") ? clamp(base.x + dx, left, baseRight - minWidth) : base.x;
    const y = edge.includes("n") ? clamp(base.y + dy, top, bottom - minHeight) : base.y;
    const next =
      edge === ""
        ? {
            ...base,
            x: clamp(x + dx, left, right - base.width),
            y: clamp(y + dy, top, viewport.height - base.height - 8),
          }
        : {
            x,
            y,
            width: edge.includes("e") ? clamp(base.width + dx, minWidth, right - x) : baseRight - x,
            height: edge.includes("s")
              ? clamp(base.height + dy, minHeight, viewport.height - y - 8)
              : bottom - y,
          };
    start.next = next;
    setFrame(next);
  }

  function finish() {
    const next = gesture.current?.next;
    gesture.current = null;
    if (!next) return;
    try {
      view.localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      // The window still works with storage disabled.
    }
  }

  return (
    <Primitive.Portal container={container}>
      <Primitive.Popup
        ref={attachWindow}
        data-slot="dialog-popup"
        data-work-window={windowId}
        data-work-window-small={small || undefined}
        initialFocus={popup}
        className={cn(
          "fixed z-50 flex min-h-0 min-w-0 flex-col overflow-hidden bg-background text-foreground outline-none [-webkit-app-region:no-drag]",
          !small && "rounded-xl border shadow-xl",
          className,
        )}
        style={{
          left: bounds.x,
          top: bounds.y,
          width: bounds.width,
          height: minimized ? "auto" : bounds.height,
        }}
        onFocusCapture={(event) => {
          if (event.currentTarget.contains(event.target)) raiseWindow(event.currentTarget);
        }}
        onPointerDown={begin}
        onPointerMove={move}
        onPointerUp={finish}
        onPointerCancel={finish}
        onLostPointerCapture={finish}
        onDoubleClick={(event) => {
          if (
            !small &&
            !gesture.current &&
            isElementOfAnyWindow(event.target) &&
            event.currentTarget.contains(event.target) &&
            isTitlebar(event.target)
          ) {
            setLarge((current) => !current);
          }
        }}
        {...props}
      >
        {children}
        {showCloseButton ? (
          <Primitive.Close
            aria-label={gt({ context: "button, closes the dialog" })`Close`}
            className="absolute end-2 top-2"
            render={<Button size="icon" variant="ghost" />}
          >
            <XIcon />
          </Primitive.Close>
        ) : null}
        {!small &&
          !large &&
          !minimized &&
          resizeEdges.map(([edge, position]) => (
            <div
              key={edge}
              aria-hidden
              className={cn("absolute z-10 touch-none", position)}
              data-window-edge={edge}
            />
          ))}
      </Primitive.Popup>
    </Primitive.Portal>
  );
}

function isTitlebar(target: Element) {
  return (
    target.closest("[data-window-titlebar], [data-slot='dialog-header']") !== null &&
    target.closest("button, a, input, select, textarea, [role='button'], [contenteditable]") ===
      null
  );
}
