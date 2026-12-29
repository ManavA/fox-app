import { useLayoutEffect, useState, type RefObject } from "react";
import { isMacPlatform } from "../lib/utils";
import { isElementOfAnyWindow } from "../lib/ownerWindow";
import { isPressMove } from "../lib/pressPointer";
import { useStableCallback } from "../hooks/useStableCallback";
import type { PaneDirection } from "./paneTree";

export type PaneDrop =
  | { readonly kind: "pane"; readonly target: string; readonly side: PaneDirection | "swap" }
  | { readonly kind: "tab" };

export interface PaneReorder {
  /** The pointer moved far enough: whatever covers the panes should make way. */
  readonly start?: () => void;
  readonly drop: (source: string, target: PaneDrop) => void;
  readonly focus: (source: string) => void;
  readonly canDrop: (source: string, target: PaneDrop) => boolean;
}

function dropSide(rect: DOMRect, x: number, y: number): PaneDirection | "swap" {
  const horizontal = (x - rect.left) / rect.width - 0.5;
  const vertical = (y - rect.top) / rect.height - 0.5;
  if (Math.max(Math.abs(horizontal), Math.abs(vertical)) < 0.25) return "swap";
  if (Math.abs(horizontal) > Math.abs(vertical)) return horizontal < 0 ? "left" : "right";
  return vertical < 0 ? "up" : "down";
}

function previewRect(rect: DOMRect, side: PaneDirection | "swap") {
  const { x, y, width, height } = rect;
  switch (side) {
    case "left":
      return { left: x, top: y, width: width / 2, height };
    case "right":
      return { left: x + width / 2, top: y, width: width / 2, height };
    case "up":
      return { left: x, top: y, width, height: height / 2 };
    case "down":
      return { left: x, top: y + height / 2, width, height: height / 2 };
    case "swap":
      return { left: x, top: y, width, height };
  }
}

export function usePaneReorder(
  container: RefObject<HTMLDivElement | null>,
  reorder: PaneReorder | undefined,
) {
  const [preview, setPreview] = useState<{
    host: HTMLElement;
    rect: ReturnType<typeof previewRect>;
    blocked: boolean;
  } | null>(null);
  const enabled = reorder !== undefined;
  const canDrop = useStableCallback(
    (source: string, target: PaneDrop) => reorder?.canDrop(source, target) === true,
  );
  const begin = useStableCallback(() => reorder?.start?.());
  const focus = useStableCallback((source: string) => reorder?.focus(source));
  const drop = useStableCallback((source: string, target: PaneDrop) =>
    reorder?.drop(source, target),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pointer gesture continues outside the split and can be cancelled before releasing the button
  useLayoutEffect(() => {
    const split = container.current;
    if (!enabled || !split) return;
    const drawer = split.closest<HTMLElement>("[data-thread-terminal-drawer]");
    if (!drawer) return;
    const document = split.ownerDocument;
    const view = document.defaultView;
    if (!view) return;
    let drag: {
      source: string;
      pointerId: number;
      pointerType: string;
      x: number;
      y: number;
      moved: boolean;
      hover: string | null;
    } | null = null;
    let ignoreClick = false;
    // The list of terminals opens over the drawer, and the pane's title bar holds the drawer's buttons.
    const isPart = (element: Element) =>
      drawer.contains(element) ||
      element.closest<HTMLElement>("[data-terminal-drawer-part]")?.dataset.terminalDrawerPart ===
        drawer.dataset.terminalDrawerId;

    const hit = ({ clientX, clientY }: PointerEvent) => {
      const element = document.elementFromPoint(clientX, clientY);
      const pane = element?.closest<HTMLElement>("[data-pane]");
      const target = pane?.dataset.pane;
      if (pane?.parentElement === split && target && target !== drag?.source) {
        const rect = pane.getBoundingClientRect();
        const side = dropSide(rect, clientX, clientY);
        return {
          key: JSON.stringify([target, side]),
          action: { kind: "pane", target, side } as const,
          rect,
          side,
        };
      }
      const bar = element?.closest<HTMLElement>(
        "[data-terminal-tab-drop], [data-right-panel-tabbar], [data-workspace-tab-strip]",
      );
      if (
        bar &&
        (isPart(bar) ||
          (drawer.dataset.terminalOwner === "right-panel" &&
            ((bar.hasAttribute("data-workspace-tab-strip") &&
              bar.closest("[data-workspace-tab-container]") ===
                drawer.closest("[data-workspace-tab-container]")) ||
              (bar.hasAttribute("data-right-panel-tabbar") &&
                bar.parentElement?.contains(drawer)))))
      ) {
        return {
          key: "tab",
          action: { kind: "tab" } as const,
          rect: bar.getBoundingClientRect(),
          side: "swap" as const,
        };
      }
      return null;
    };
    const start = (event: PointerEvent) => {
      ignoreClick = false;
      const target = event.target;
      if (
        drag ||
        event.button !== 0 ||
        event.pointerType === "touch" ||
        !isElementOfAnyWindow(target) ||
        !isPart(target)
      )
        return;
      const title = target.closest<HTMLElement>("[data-terminal-drag-name]");
      const pane = target.closest<HTMLElement>("[data-pane]");
      const modified =
        event.shiftKey && (isMacPlatform(view.navigator.platform) ? event.metaKey : event.ctrlKey);
      const source =
        title?.dataset.terminalDragName ??
        (modified && pane?.parentElement === split ? pane.dataset.pane : undefined);
      if (
        !source ||
        (!title &&
          !Array.from(split.children).some(
            (entry) => entry.getAttribute("data-pane") === source && !entry.hasAttribute("inert"),
          ))
      )
        return;
      if (!title) {
        event.preventDefault();
        event.stopPropagation();
        focus(source);
      }
      drag = {
        source,
        pointerId: event.pointerId,
        pointerType: event.pointerType,
        x: event.clientX,
        y: event.clientY,
        moved: false,
        hover: null,
      };
    };
    const move = (event: PointerEvent) => {
      if (!drag || !isPressMove(drag, event)) return;
      if (!drag.moved && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 6) return;
      if (!drag.moved && event.isTrusted) {
        try {
          split.setPointerCapture(drag.pointerId);
        } catch {
          // The document listeners still handle a release inside the window.
        }
      }
      if (!drag.moved) begin();
      drag.moved = true;
      event.preventDefault();
      event.stopPropagation();
      const target = hit(event);
      const hover = target?.key ?? null;
      if (hover === drag.hover) return;
      drag.hover = hover;
      setPreview(
        target
          ? {
              host: document.body,
              rect: previewRect(target.rect, target.side),
              blocked: !canDrop(drag.source, target.action),
            }
          : null,
      );
    };
    const finish = (event?: PointerEvent) => {
      if (!drag || (event && event.pointerId !== drag.pointerId)) return;
      const target = event?.type === "pointerup" && drag.moved ? hit(event) : null;
      const { source, moved, pointerId } = drag;
      drag = null;
      if (split.hasPointerCapture(pointerId)) split.releasePointerCapture(pointerId);
      if (!moved) return;
      ignoreClick = true;
      setPreview(null);
      if (event?.type === "pointerup") event.preventDefault();
      if (target && canDrop(source, target.action)) drop(source, target.action);
    };
    const keydown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !drag?.moved) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      finish();
    };
    const click = (event: MouseEvent) => {
      if (!ignoreClick) return;
      ignoreClick = false;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    const cancel = () => finish();
    document.addEventListener("pointerdown", start, true);
    document.addEventListener("pointermove", move, true);
    document.addEventListener("pointerup", finish, true);
    document.addEventListener("pointercancel", finish, true);
    document.addEventListener("click", click, true);
    view.addEventListener("keydown", keydown, true);
    view.addEventListener("blur", cancel);
    return () => {
      document.removeEventListener("pointerdown", start, true);
      document.removeEventListener("pointermove", move, true);
      document.removeEventListener("pointerup", finish, true);
      document.removeEventListener("pointercancel", finish, true);
      document.removeEventListener("click", click, true);
      view.removeEventListener("keydown", keydown, true);
      view.removeEventListener("blur", cancel);
      cancel();
    };
  }, [enabled, container, begin, canDrop, drop, focus]);
  return preview;
}
