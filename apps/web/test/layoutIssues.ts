const TOLERANCE = 2;

function intersection(rect: DOMRect, clip: DOMRect, x = true, y = true): DOMRect {
  const left = x ? Math.max(rect.left, clip.left) : rect.left;
  const top = y ? Math.max(rect.top, clip.top) : rect.top;
  const right = x ? Math.min(rect.right, clip.right) : rect.right;
  const bottom = y ? Math.min(rect.bottom, clip.bottom) : rect.bottom;
  return new DOMRect(left, top, Math.max(0, right - left), Math.max(0, bottom - top));
}

function paintRect(rect: DOMRect, element: Element) {
  let painted = rect;
  let clipped = false;
  let truncated = false;
  for (let parent: Element | null = element; parent; parent = parent.parentElement) {
    const style = getComputedStyle(parent);
    if (style.visibility !== "visible" || Number(style.opacity) === 0) return null;
    const clipsX = style.overflowX !== "visible";
    const clipsY = style.overflowY !== "visible";
    if (!clipsX && !clipsY) continue;
    const bounds = parent.getBoundingClientRect();
    const margin =
      style.overflowX === "clip" ? Number.parseFloat(style.overflowClipMargin) || 0 : 0;
    const viewport = new DOMRect(
      bounds.x + parent.clientLeft - margin,
      bounds.y + parent.clientTop - margin,
      parent.clientWidth + 2 * margin,
      parent.clientHeight + 2 * margin,
    );
    const next = intersection(painted, viewport, clipsX, clipsY);
    if (painted.width - next.width > TOLERANCE || painted.height - next.height > TOLERANCE) {
      if (parent.clientWidth <= 1 && parent.clientHeight <= 1) return null;
      truncated ||= style.textOverflow === "ellipsis" || style.webkitLineClamp !== "none";
      clipped ||= !/auto|scroll/.test(style.overflow);
    }
    painted = next;
  }
  painted = intersection(painted, new DOMRect(0, 0, innerWidth, innerHeight));
  return { painted, clipped: clipped && !truncated };
}

/** Checks painted text and the hit target at the center of each visible control. */
export function layoutIssues(root: Element): string[] {
  const issues = new Set<string>();
  const text: { label: string; rect: DOMRect; element: Element }[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  while (walker.nextNode()) {
    const node = walker.currentNode;
    const label = node.textContent?.trim();
    const element = node.parentElement;
    // The light that moves over a running step is a second copy of its text.
    if (!element || !label || element.closest("script, style, svg, .live-activity-focus")) continue;
    range.selectNodeContents(node);
    for (const rect of range.getClientRects()) {
      const result = paintRect(rect, element);
      if (!result || result.painted.width < TOLERANCE || result.painted.height < TOLERANCE)
        continue;
      if (result.clipped) issues.add(`Clipped text: ${label}`);
      for (const other of text) {
        if (other.element === element) continue;
        const overlap = intersection(result.painted, other.rect);
        if (overlap.width > TOLERANCE && overlap.height > TOLERANCE) {
          issues.add(`Overlapping text: ${other.label} / ${label}`);
        }
      }
      text.push({ label, rect: result.painted, element });
    }
  }

  for (const control of root.querySelectorAll(
    'button, [role="button"], a[href], input, select, textarea, [contenteditable="true"]',
  )) {
    if (control.closest("[inert]")) continue;
    const rect = control.getBoundingClientRect();
    const result = paintRect(rect, control);
    if (!result || result.painted.width < TOLERANCE || result.painted.height < TOLERANCE) continue;
    const { painted } = result;
    const hit = document.elementFromPoint(
      painted.x + painted.width / 2,
      painted.y + painted.height / 2,
    );
    if (hit && !control.contains(hit) && !hit.contains(control)) {
      const label = control.getAttribute("aria-label") ?? control.textContent?.trim();
      issues.add(`Covered control: ${label || control.localName}`);
    }
  }
  return [...issues];
}
