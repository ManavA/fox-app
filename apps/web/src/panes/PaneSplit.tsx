import { useGT } from "gt-react";
import { useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";

import { cn } from "~/lib/utils";
import {
  layoutPanes,
  setSplitRatio,
  type PaneDivider,
  type PaneLayout,
  type PaneRect,
} from "./paneTree";

/** A pane stays at least this big while its divider is dragged, if the split has the room. */
const MIN_PANE_PX = 80;
const KEY_STEP = 0.05;

const percent = (fraction: number) => `${fraction * 100}%`;

const rectStyle = ({ x, y, width, height }: PaneRect) => ({
  left: percent(x),
  top: percent(y),
  width: percent(width),
  height: percent(height),
});

/**
 * Draws one tab's panes. They are siblings placed by the tree, so a split, a close or a zoom keeps
 * the other panes mounted.
 */
export function PaneSplit({
  layout,
  active,
  renderPane,
  onLayoutChange,
  minimumHorizontalPaneWidth = MIN_PANE_PX,
}: {
  readonly layout: PaneLayout;
  readonly active: string;
  readonly renderPane: (pane: string, isShown: boolean) => ReactNode;
  readonly onLayoutChange: (layout: PaneLayout) => void;
  readonly minimumHorizontalPaneWidth?: number;
}) {
  const gt = useGT();
  const container = useRef<HTMLDivElement>(null);
  const [resize, setResize] = useState<{ readonly path: string; readonly ratio: number } | null>(
    null,
  );
  const root = resize ? setSplitRatio(layout.root, resize.path, resize.ratio) : layout.root;
  const { panes, dividers } = layoutPanes(root);
  const isZoomed = layout.zoomed && panes.has(active);

  return (
    <div ref={container} className="relative h-full w-full overflow-hidden">
      {[...panes].map(([pane, rect]) => {
        const isShown = !isZoomed || pane === active;
        return (
          <div
            key={pane}
            data-pane={pane}
            // The hidden panes keep their size, so their programs do not redraw.
            inert={!isShown}
            className={cn("absolute", !isShown && "invisible")}
            style={isZoomed && isShown ? { inset: 0 } : rectStyle(rect)}
          >
            {renderPane(pane, isShown)}
          </div>
        );
      })}
      {isZoomed
        ? null
        : dividers.map((divider) => (
            <PaneSplitDivider
              key={divider.path}
              divider={divider}
              container={container}
              minimumHorizontalPaneWidth={minimumHorizontalPaneWidth}
              label={
                divider.direction === "horizontal" ? gt`Resize pane width` : gt`Resize pane height`
              }
              onResize={(ratio) => setResize({ path: divider.path, ratio })}
              onResizeEnd={(ratio) => {
                setResize(null);
                if (ratio === null) return;
                onLayoutChange({
                  ...layout,
                  root: setSplitRatio(layout.root, divider.path, ratio),
                });
              }}
            />
          ))}
    </div>
  );
}

function PaneSplitDivider({
  divider: { direction, ratio, area },
  container,
  minimumHorizontalPaneWidth,
  label,
  onResize,
  onResizeEnd,
}: {
  readonly divider: PaneDivider;
  readonly container: { readonly current: HTMLDivElement | null };
  readonly label: string;
  readonly minimumHorizontalPaneWidth: number;
  readonly onResize: (ratio: number) => void;
  /** Null when the drag was cancelled or went nowhere. */
  readonly onResizeEnd: (ratio: number | null) => void;
}) {
  const isHorizontal = direction === "horizontal";
  const drag = useRef<{ readonly pointerId: number; ratio: number | null } | null>(null);

  const ratioAt = (event: ReactPointerEvent) => {
    const bounds = container.current!.getBoundingClientRect();
    const [start, size] = isHorizontal
      ? [bounds.left + area.x * bounds.width, area.width * bounds.width]
      : [bounds.top + area.y * bounds.height, area.height * bounds.height];
    const min = Math.min(0.5, (isHorizontal ? minimumHorizontalPaneWidth : MIN_PANE_PX) / size);
    const at = ((isHorizontal ? event.clientX : event.clientY) - start) / size;
    return Math.min(1 - min, Math.max(min, at));
  };
  const finish = (event: ReactPointerEvent, isKept: boolean) => {
    if (drag.current?.pointerId !== event.pointerId) return;
    const { ratio: dragged } = drag.current;
    drag.current = null;
    onResizeEnd(isKept ? dragged : null);
  };
  const smallerKey = isHorizontal ? "ArrowLeft" : "ArrowUp";
  const largerKey = isHorizontal ? "ArrowRight" : "ArrowDown";

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-orientation={isHorizontal ? "vertical" : "horizontal"}
      aria-valuemin={10}
      aria-valuemax={90}
      aria-valuenow={Math.round(ratio * 100)}
      className={cn(
        "group/divider absolute z-10 touch-none outline-hidden",
        isHorizontal
          ? "w-[7px] -translate-x-1/2 cursor-col-resize any-pointer-coarse:w-4"
          : "h-[7px] -translate-y-1/2 cursor-row-resize any-pointer-coarse:h-4",
      )}
      style={
        isHorizontal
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
        if (event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { pointerId: event.pointerId, ratio: null };
      }}
      onPointerMove={(event) => {
        if (drag.current?.pointerId !== event.pointerId) return;
        drag.current.ratio = ratioAt(event);
        onResize(drag.current.ratio);
      }}
      onPointerUp={(event) => finish(event, true)}
      onPointerCancel={(event) => finish(event, false)}
      onKeyDown={(event) => {
        if (event.key !== smallerKey && event.key !== largerKey) return;
        event.preventDefault();
        onResizeEnd(ratio + (event.key === largerKey ? KEY_STEP : -KEY_STEP));
      }}
    >
      <div
        className={cn(
          "absolute bg-border transition-colors group-hover/divider:bg-primary/60 group-focus-visible/divider:bg-primary",
          isHorizontal ? "inset-y-0 left-1/2 w-px" : "inset-x-0 top-1/2 h-px",
        )}
      />
    </div>
  );
}
