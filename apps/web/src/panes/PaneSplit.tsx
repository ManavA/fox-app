import { useGT } from "gt-react";
import { useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";

import { createPortal } from "react-dom";
import { usePaneReorder, type PaneReorder } from "./usePaneReorder";

import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import {
  layoutPanes,
  setSplitRatio,
  type PaneDivider,
  type PaneLayout,
  type PaneNode,
  type PaneRect,
} from "./paneTree";

const MIN_PANE_PX = 80;
const KEY_STEP = 16;

export interface SplitResizeLimits {
  readonly min: number;
  readonly max: number;
  readonly collapseAtEnd?: () => void;
}

const percent = (fraction: number) => `${fraction * 100}%`;

const rectStyle = ({ x, y, width, height }: PaneRect) => ({
  left: percent(x),
  top: percent(y),
  width: percent(width),
  height: percent(height),
});

export function PaneSplit({
  layout,
  displayRoot: providedDisplayRoot,
  active,
  overlay,
  renderPane,
  onLayoutChange,
  limitsForDivider,
  onResizeSplit,
  reorder,
  retainedPanes,
}: {
  readonly layout: PaneLayout;
  readonly displayRoot?: PaneNode;
  readonly active: string;
  readonly overlay?: string | undefined;
  readonly renderPane: (pane: string, isShown: boolean) => ReactNode;
  readonly onLayoutChange?: (layout: PaneLayout) => void;
  readonly limitsForDivider?: (divider: PaneDivider) => SplitResizeLimits | undefined;
  readonly reorder?: PaneReorder;
  readonly retainedPanes?: readonly string[];
  readonly onResizeSplit?: (divider: PaneDivider, ratio: number | "reset") => void;
}) {
  const gt = useGT();
  const container = useRef<HTMLDivElement>(null);
  const dropPreview = usePaneReorder(container, reorder);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [resize, setResize] = useState<{ path: string; ratio: number; collapse: boolean } | null>(
    null,
  );
  const [measure] = useState(() => (node: HTMLDivElement | null) => {
    container.current = node;
    if (!node) return;
    const update = () => setSize({ width: node.clientWidth, height: node.clientHeight });
    update();
    return observeResize(node, update);
  });
  const displayRoot = providedDisplayRoot ?? layout.root;
  const display = layoutPanes(displayRoot);
  const dragging =
    resize &&
    !layout.zoomed &&
    overlay === undefined &&
    display.dividers.some((divider) => divider.path === resize.path)
      ? resize
      : null;
  if (resize && !dragging) setResize(null);
  const { panes, dividers } = dragging
    ? layoutPanes(setSplitRatio(displayRoot, dragging.path, dragging.ratio, false))
    : display;
  const isZoomed = layout.zoomed && panes.has(active);
  const all = displayRoot === layout.root ? panes : layoutPanes(layout.root).panes;

  return (
    <div ref={measure} className="relative h-full w-full overflow-hidden">
      {dropPreview
        ? createPortal(
            <div
              aria-hidden
              data-pane-drop-preview=""
              className={cn(
                "pointer-events-none fixed z-[100] border-2",
                dropPreview.blocked
                  ? "border-destructive bg-destructive/20"
                  : "border-primary bg-primary/20",
              )}
              style={dropPreview.rect}
            />,
            dropPreview.host,
          )
        : null}
      {(retainedPanes ?? [...all.keys()]).map((pane) => {
        const rect = panes.get(pane);
        const savedRect = rect ?? all.get(pane);
        const isOverlay = pane === overlay;
        const isShown = isOverlay || (isZoomed ? pane === active : rect !== undefined);
        return (
          <div
            key={pane}
            data-pane={pane}
            inert={!isShown}
            className={cn("absolute", !isShown && "invisible", isOverlay && "z-[51]")}
            style={
              isOverlay || (isZoomed && isShown)
                ? { inset: 0 }
                : (rect ?? savedRect)
                  ? rectStyle((rect ?? savedRect)!)
                  : { inset: 0 }
            }
          >
            {renderPane(pane, isShown)}
          </div>
        );
      })}
      {dragging ? (
        <div
          aria-hidden
          className={cn(
            "absolute inset-0 z-30 select-none",
            dividers.find((divider) => divider.path === dragging.path)?.direction === "horizontal"
              ? "cursor-col-resize"
              : "cursor-row-resize",
          )}
        />
      ) : null}
      {!isZoomed && overlay === undefined
        ? dividers.map((divider, index) => (
            <PaneSplitDivider
              key={divider.path}
              divider={divider}
              container={container}
              size={size}
              limits={limitsForDivider?.(display.dividers[index]!)}
              collapse={dragging?.path === divider.path && dragging.collapse}
              label={
                divider.direction === "horizontal" ? gt`Resize pane width` : gt`Resize pane height`
              }
              onResize={(ratio, collapse) => setResize({ path: divider.path, ratio, collapse })}
              onResizeEnd={(ratio) => {
                setResize(null);
                if (ratio === null) return;
                if (onResizeSplit) onResizeSplit(divider, ratio);
                else
                  onLayoutChange?.({
                    ...layout,
                    root: setSplitRatio(layout.root, divider.path, ratio === "reset" ? 0.5 : ratio),
                  });
              }}
            />
          ))
        : null}
    </div>
  );
}

function PaneSplitDivider({
  divider: { direction, ratio, area },
  container,
  size,
  limits,
  collapse,
  label,
  onResize,
  onResizeEnd,
}: {
  readonly divider: PaneDivider;
  readonly container: { readonly current: HTMLDivElement | null };
  readonly size: { width: number; height: number };
  readonly limits: SplitResizeLimits | undefined;
  readonly collapse: boolean;
  readonly label: string;
  readonly onResize: (ratio: number, collapse: boolean) => void;
  readonly onResizeEnd: (ratio: number | "reset" | null) => void;
}) {
  const horizontal = direction === "horizontal";
  const drag = useRef<{ pointerId: number; start: number; pixels: number; moved: boolean } | null>(
    null,
  );
  const extent = horizontal ? area.width * size.width : area.height * size.height;
  const minimum = Math.min(extent / 2, Math.max(MIN_PANE_PX, extent / 10));
  const min = limits?.min ?? minimum;
  const max = limits?.max ?? extent - minimum;
  const pixels = ratio * extent;
  const coordinate = (event: ReactPointerEvent) => (horizontal ? event.clientX : event.clientY);
  const resizeAt = (event: ReactPointerEvent, active: NonNullable<typeof drag.current>) => {
    const delta = coordinate(event) - active.start;
    if (Math.abs(delta) >= 2) active.moved = true;
    const raw = active.pixels + delta;
    return {
      ratio: Math.min(max, Math.max(min, raw)) / extent,
      collapse: limits?.collapseAtEnd !== undefined && raw > max + 8,
    };
  };
  const finish = (event: ReactPointerEvent, keep: boolean) => {
    const active = drag.current;
    if (active?.pointerId !== event.pointerId) return;
    drag.current = null;
    const next = resizeAt(event, active);
    if (keep && active.moved && next.collapse) {
      onResizeEnd(null);
      limits?.collapseAtEnd?.();
    } else {
      onResizeEnd(keep && active.moved ? next.ratio : null);
    }
  };

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-orientation={horizontal ? "vertical" : "horizontal"}
      aria-valuemin={Math.round(min)}
      aria-valuemax={Math.round(max)}
      aria-valuenow={Math.round(pixels)}
      className={cn(
        "group/divider absolute z-40 touch-none select-none outline-hidden",
        horizontal
          ? "w-2 -translate-x-1/2 cursor-col-resize any-pointer-coarse:w-4"
          : "h-2 -translate-y-1/2 cursor-row-resize any-pointer-coarse:h-4",
      )}
      style={
        horizontal
          ? {
              left: percent(area.x + area.width * ratio),
              top: percent(area.y),
              height: percent(area.height),
            }
          : {
              top: percent(area.y + area.height * ratio),
              left: percent(area.x),
              width: percent(area.width),
            }
      }
      onPointerDown={(event) => {
        if (!container.current || extent === 0 || event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.focus({ preventScroll: true });
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = {
          pointerId: event.pointerId,
          start: coordinate(event),
          pixels,
          moved: false,
        };
      }}
      onPointerMove={(event) => {
        const active = drag.current;
        if (active?.pointerId !== event.pointerId) return;
        const next = resizeAt(event, active);
        if (active.moved) onResize(next.ratio, next.collapse);
      }}
      onPointerUp={(event) => finish(event, true)}
      onPointerCancel={(event) => finish(event, false)}
      onLostPointerCapture={(event) => finish(event, false)}
      onDoubleClick={() => onResizeEnd("reset")}
      onKeyDown={(event) => {
        const smaller = horizontal ? "ArrowLeft" : "ArrowUp";
        const larger = horizontal ? "ArrowRight" : "ArrowDown";
        if (extent === 0) return;
        let next: number;
        switch (event.key) {
          case smaller:
            next = pixels - KEY_STEP;
            break;
          case larger:
            next = pixels + KEY_STEP;
            break;
          case "Home":
            next = min;
            break;
          case "End":
            next = max;
            break;
          default:
            return;
        }
        event.preventDefault();
        onResizeEnd(Math.min(max, Math.max(min, next)) / extent);
      }}
    >
      <div
        className={cn(
          "absolute bg-border group-hover/divider:bg-primary/60 group-focus-visible/divider:bg-primary",
          horizontal ? "inset-y-0 left-1/2 w-px" : "inset-x-0 top-1/2 h-px",
          collapse && "w-0.5 bg-destructive!",
        )}
      />
    </div>
  );
}
