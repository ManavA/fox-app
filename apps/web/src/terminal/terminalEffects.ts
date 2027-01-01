import type { TerminalCellRect } from "@t3tools/terminal-ghostty/surface";

import { glideFrom, motionTiming } from "../motion";

interface TerminalEffectChoices {
  readonly cursorTrail: boolean;
  readonly smoothScrolling: boolean;
  readonly copyLight: boolean;
}

function overlay(mount: HTMLElement, name: string): HTMLElement {
  const element = mount.ownerDocument.createElement("div");
  element.setAttribute("aria-hidden", "true");
  element.dataset.terminalEffect = name;
  element.style.cssText = "position:absolute;pointer-events:none;overflow:clip;";
  return element;
}

const place = (element: HTMLElement, { left, top, width, height }: TerminalCellRect) =>
  Object.assign(element.style, {
    left: `${left}px`,
    top: `${top}px`,
    width: `${width}px`,
    height: `${height}px`,
  });

/** What a terminal shows besides its text. It never touches the grid, and nothing waits for it. */
export function terminalEffects(mount: HTMLElement, read: () => TerminalEffectChoices) {
  const view = mount.ownerDocument.defaultView ?? window;
  let trail: HTMLElement | null = null;
  let leaving: HTMLCanvasElement | null = null;
  let copiedInFrame = false;

  return {
    onCursorMove(from: TerminalCellRect, to: TerminalCellRect) {
      const timing = motionTiming("move", view);
      if (!read().cursorTrail || timing.duration === 0) return;
      if (trail === null || !trail.isConnected) {
        trail = overlay(mount, "cursor-trail");
        trail.style.background = "var(--primary)";
        mount.append(trail);
      }
      place(trail, to);
      for (const animation of trail.getAnimations()) animation.cancel();
      trail.animate(
        [
          {
            transform: `translate(${from.left - to.left}px, ${from.top - to.top}px)`,
            opacity: 0.5,
          },
          { transform: "none", opacity: 0 },
        ],
        { ...timing, fill: "forwards" },
      );
    },

    /** Called while the canvas still shows the text from before the scroll. */
    onScroll(canvas: HTMLCanvasElement, pixels: number) {
      const timing = motionTiming("move", view);
      if (!read().smoothScrolling || timing.duration === 0) return;
      if (Math.abs(pixels) >= canvas.clientHeight) return;
      const offset = new DOMMatrixReadOnly(view.getComputedStyle(canvas).transform).m42;
      if (leaving === null || !leaving.isConnected) {
        leaving = canvas.ownerDocument.createElement("canvas");
        leaving.setAttribute("aria-hidden", "true");
        leaving.dataset.terminalEffect = "scroll";
        leaving.style.cssText =
          "position:absolute;inset:0;width:100%;height:100%;pointer-events:none;visibility:hidden;";
        canvas.after(leaving);
        mount.style.overflow = "clip";
      }
      if (!copiedInFrame) {
        copiedInFrame = true;
        view.requestAnimationFrame(() => (copiedInFrame = false));
        leaving.width = canvas.width;
        leaving.height = canvas.height;
        leaving.getContext("2d", { alpha: false })?.drawImage(canvas, 0, 0);
      }
      for (const animation of leaving.getAnimations()) animation.cancel();
      // The old text ends where the new text begins, so the two never overlap.
      const above = pixels > 0;
      const edge = Math.abs(pixels);
      const clip = above
        ? `inset(0 0 calc(100% - ${edge}px) 0)`
        : `inset(calc(100% - ${edge}px) 0 0 0)`;
      leaving.animate(
        [
          { transform: `translateY(${offset}px)`, visibility: "visible", clipPath: clip },
          { transform: `translateY(${-pixels}px)`, visibility: "visible", clipPath: clip },
        ],
        timing,
      );
      glideFrom(canvas, { y: offset + pixels });
    },

    onCopy(rows: readonly TerminalCellRect[]) {
      const timing = motionTiming("light", view);
      if (!read().copyLight || timing.duration === 0 || rows.length === 0) return;
      mount.querySelector('[data-terminal-effect="copied"]')?.remove();
      const left = Math.min(...rows.map((row) => row.left));
      const top = Math.min(...rows.map((row) => row.top));
      const right = Math.max(...rows.map((row) => row.left + row.width));
      const bottom = Math.max(...rows.map((row) => row.top + row.height));
      const area = overlay(mount, "copied");
      place(area, { left, top, width: right - left, height: bottom - top });
      area.style.clipPath = `path("${rows
        .map(
          (row) => `M${row.left - left} ${row.top - top}h${row.width}v${row.height}h${-row.width}z`,
        )
        .join("")}")`;
      const band = mount.ownerDocument.createElement("div");
      band.style.cssText =
        "height:100%;background:linear-gradient(100deg,transparent 30%,color-mix(in srgb,var(--foreground) 32%,transparent) 50%,transparent 70%);";
      area.append(band);
      mount.append(area);
      void band
        .animate([{ transform: "translateX(-100%)" }, { transform: "translateX(100%)" }], timing)
        .finished.then(
          () => area.remove(),
          () => area.remove(),
        );
    },
  };
}
