// Adapted from herdr's src/layout.rs (https://github.com/herdrdev/herdr), licensed under the
// Apache License 2.0; see third-party-licenses/herdr.txt. Changed: rewritten in TypeScript as pure
// functions over plain data, with string pane ids and sizes in fractions, and with repair of
// stored trees and restore of closed panes added.

/** "horizontal" puts the two sides next to each other, "vertical" one above the other. */
export type SplitDirection = "horizontal" | "vertical";

/** Plain data, so a layout can be stored as it is. A string is a pane, whatever that pane shows. */
export type PaneNode = string | PaneSplitNode;

export interface PaneSplitNode {
  readonly direction: SplitDirection;
  /** The first side's share. */
  readonly ratio: number;
  readonly first: PaneNode;
  readonly second: PaneNode;
}

/** How one tab arranges its panes. The caller knows which one is active and what each one shows. */
export interface PaneLayout {
  readonly root: PaneNode;
  /** The active pane fills the tab, and the others wait behind it. */
  readonly zoomed: boolean;
}

/** The way from the root to a split: "0" for each first side, "1" for each second. */
export type SplitPath = string;

export interface PaneRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface PaneDivider {
  readonly path: SplitPath;
  readonly direction: SplitDirection;
  readonly ratio: number;
  /** The whole split, both sides. */
  readonly area: PaneRect;
}

/** Where splitting stops and a new pane gets a tab of its own. Stored layouts may hold more. */
export const MAX_PANES_PER_TAB = 4;

const validRatio = (ratio: number) =>
  Number.isFinite(ratio) ? Math.min(0.9, Math.max(0.1, ratio)) : 0.5;

export function paneIds(node: PaneNode): string[] {
  return typeof node === "string" ? [node] : [...paneIds(node.first), ...paneIds(node.second)];
}

/** Panes in one line, all the same size. `panes` must not be empty. */
export function paneRow(panes: readonly string[], direction: SplitDirection): PaneNode {
  const [first, ...rest] = panes;
  if (first === undefined) throw new Error("A layout needs a pane");
  if (rest.length === 0) return first;
  return { direction, ratio: 1 / panes.length, first, second: paneRow(rest, direction) };
}

/** `pane` takes the right or lower half of `target`. */
export function splitPane(
  root: PaneNode,
  target: string,
  pane: string,
  direction: SplitDirection,
): PaneNode {
  if (typeof root === "string") {
    return root === target ? { direction, ratio: 0.5, first: target, second: pane } : root;
  }
  return {
    ...root,
    first: splitPane(root.first, target, pane, direction),
    second: splitPane(root.second, target, pane, direction),
  };
}

/** The other side of the pane's split takes its room. Null when it was the last pane. */
export function removePane(root: PaneNode, pane: string): PaneNode | null {
  if (typeof root === "string") return root === pane ? null : root;
  const first = removePane(root.first, pane);
  const second = removePane(root.second, pane);
  if (first === null) return second;
  if (second === null) return first;
  return { ...root, first, second };
}

export function setSplitRatio(
  root: PaneNode,
  path: SplitPath,
  ratio: number,
  clamp = true,
): PaneNode {
  if (typeof root === "string") return root;
  if (path === "") return { ...root, ratio: clamp ? validRatio(ratio) : ratio };
  const side = path[0] === "0" ? "first" : "second";
  return { ...root, [side]: setSplitRatio(root[side], path.slice(1), ratio, clamp) };
}

/** Where everything goes, in fractions of the tab. */
export function layoutPanes(root: PaneNode): {
  readonly panes: ReadonlyMap<string, PaneRect>;
  readonly dividers: readonly PaneDivider[];
} {
  const panes = new Map<string, PaneRect>();
  const dividers: PaneDivider[] = [];
  const place = (node: PaneNode, area: PaneRect, path: SplitPath) => {
    if (typeof node === "string") {
      panes.set(node, area);
      return;
    }
    const { direction, ratio } = node;
    const { x, y, width, height } = area;
    dividers.push({ path, direction, ratio, area });
    if (direction === "horizontal") {
      place(node.first, { ...area, width: width * ratio }, `${path}0`);
      place(node.second, { ...area, x: x + width * ratio, width: width * (1 - ratio) }, `${path}1`);
    } else {
      place(node.first, { ...area, height: height * ratio }, `${path}0`);
      place(
        node.second,
        { ...area, y: y + height * ratio, height: height * (1 - ratio) },
        `${path}1`,
      );
    }
  };
  place(root, { x: 0, y: 0, width: 1, height: 1 }, "");
  return { panes, dividers };
}

/** Drops panes that are gone and puts panes the tree does not know at its end. */
export function reconcilePanes(root: PaneNode, panes: readonly string[]): PaneNode {
  const known = paneIds(root);
  let next: PaneNode | null = root;
  for (const pane of known) {
    if (next !== null && !panes.includes(pane)) next = removePane(next, pane);
  }
  for (const pane of panes) {
    if (known.includes(pane)) continue;
    next = next === null ? pane : splitPane(next, paneIds(next).at(-1)!, pane, "horizontal");
  }
  return next ?? root;
}

/** Puts a closed pane back where it was in `before`, or at the end if the rest has changed. */
export function restorePane(root: PaneNode, before: PaneNode, pane: string): PaneNode {
  const panes = [...paneIds(root), pane];
  const old = reconcilePanes(
    before,
    paneIds(before).filter((id) => panes.includes(id)),
  );
  return JSON.stringify(removePane(old, pane)) === JSON.stringify(root)
    ? old
    : reconcilePanes(root, panes);
}

/** Reads a stored tree. Null when it is damaged or names a pane twice. */
export function decodePaneTree(stored: unknown): PaneNode | null {
  const seen = new Set<string>();
  const decode = (value: unknown): PaneNode | null => {
    if (typeof value === "string") {
      if (value === "" || seen.has(value)) return null;
      seen.add(value);
      return value;
    }
    if (typeof value !== "object" || value === null) return null;
    const { direction, ratio, ...sides } = value as Record<string, unknown>;
    if (direction !== "horizontal" && direction !== "vertical") return null;
    const first = decode(sides.first);
    const second = decode(sides.second);
    if (first === null || second === null) return null;
    return { direction, ratio: validRatio(typeof ratio === "number" ? ratio : NaN), first, second };
  };
  return decode(stored);
}

export type PaneDirection = "left" | "right" | "up" | "down";

export function neighborPane(
  root: PaneNode,
  from: string,
  direction: PaneDirection,
  previous?: string,
): string | null {
  const { panes } = layoutPanes(root);
  const source = panes.get(from);
  if (!source) return null;
  const horizontal = direction === "left" || direction === "right";
  const forward = direction === "right" || direction === "down";
  const axis = horizontal ? "x" : "y";
  const length = horizontal ? "width" : "height";
  const cross = horizontal ? "y" : "x";
  const breadth = horizontal ? "height" : "width";
  const edge = source[axis] + (forward ? source[length] : 0);
  const epsilon = 1e-9;
  let best: string | null = null;
  let longest = epsilon;
  for (const [id, rect] of panes) {
    if (id === from || Math.abs(rect[axis] + (forward ? 0 : rect[length]) - edge) > epsilon) {
      continue;
    }
    const overlap =
      Math.min(source[cross] + source[breadth], rect[cross] + rect[breadth]) -
      Math.max(source[cross], rect[cross]);
    if (overlap <= epsilon) continue;
    if (id === previous) return id;
    if (overlap > longest + epsilon || best === null) {
      best = id;
      longest = overlap;
    }
  }
  return best;
}

export const oppositePaneDirection: Record<PaneDirection, PaneDirection> = {
  left: "right",
  right: "left",
  up: "down",
  down: "up",
};

export function replacePane(root: PaneNode, pane: string, replacement: string): PaneNode {
  if (typeof root === "string") return root === pane ? replacement : root;
  return {
    ...root,
    first: replacePane(root.first, pane, replacement),
    second: replacePane(root.second, pane, replacement),
  };
}

export function swapPanes(root: PaneNode, first: string, second: string): PaneNode {
  const ids = paneIds(root);
  if (first === second || !ids.includes(first) || !ids.includes(second)) return root;
  const swap = (node: PaneNode): PaneNode => {
    if (typeof node !== "string")
      return { ...node, first: swap(node.first), second: swap(node.second) };
    if (node === first) return second;
    return node === second ? first : node;
  };
  return swap(root);
}

export function insertPane(
  root: PaneNode,
  target: string,
  pane: string,
  side: PaneDirection,
): PaneNode {
  if (typeof root !== "string") {
    return {
      ...root,
      first: insertPane(root.first, target, pane, side),
      second: insertPane(root.second, target, pane, side),
    };
  }
  if (root !== target) return root;
  const before = side === "left" || side === "up";
  return {
    direction: side === "left" || side === "right" ? "horizontal" : "vertical",
    ratio: 0.5,
    first: before ? pane : root,
    second: before ? root : pane,
  };
}

export function movePane(
  root: PaneNode,
  pane: string,
  target: string,
  side: PaneDirection,
): PaneNode {
  const ids = paneIds(root);
  if (pane === target || !ids.includes(pane) || !ids.includes(target)) return root;
  const remaining = removePane(root, pane);
  return remaining === null ? root : insertPane(remaining, target, pane, side);
}

export function balancePanes(root: PaneNode): PaneNode {
  if (typeof root === "string") return root;
  const slots = (node: PaneNode, direction: SplitDirection): number =>
    typeof node === "string" || node.direction !== direction
      ? 1
      : slots(node.first, direction) + slots(node.second, direction);
  const first = slots(root.first, root.direction);
  const second = slots(root.second, root.direction);
  return {
    ...root,
    ratio: first / (first + second),
    first: balancePanes(root.first),
    second: balancePanes(root.second),
  };
}
