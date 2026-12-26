import type { FoxMapResult } from "@t3tools/contracts/fox";

export type FoxMapModule = FoxMapResult["modules"][number];
export type FoxMapCheckout = FoxMapResult["checkouts"][number];

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** The smallest tile that still holds a module's name and one line of text. */
const MIN_WIDTH = 84;
const MIN_HEIGHT = 44;
/** One line that names a checkout, and how many of them a tile makes room for. */
export const FOX_MAP_MARK_HEIGHT = 22;
const MARKS = 2;

/** No tile is drawn for less than this part of the largest one, so that small modules fit. */
const LEAST_WEIGHT = 1 / 4;
/** The same for a module that has to name a checkout. */
const LEAST_MARKED_WEIGHT = 1 / 2;

/**
 * Fills a box with rows of tiles in the given order, each tile's area in proportion to its weight.
 * Of all ways to break the rows it takes the one with the squarest tiles, or null when none keeps
 * every tile readable.
 */
function layoutRows(
  tiles: ReadonlyArray<{ readonly weight: number; readonly minHeight: number }>,
  width: number,
  height: number,
): Box[] | null {
  const total = tiles.reduce((sum, { weight }) => sum + weight, 0);
  // The best rows for the first `index` tiles, and where the last of them starts.
  const best = [{ cost: 0, start: 0 }];
  for (let end = 1; end <= tiles.length; end++) {
    let choice = { cost: Infinity, start: 0 };
    let sum = 0;
    let lightest = Infinity;
    let minHeight = 0;
    for (let start = end - 1; start >= 0; start--) {
      const { weight, minHeight: needed } = tiles[start]!;
      sum += weight;
      lightest = Math.min(lightest, weight);
      minHeight = Math.max(minHeight, needed);
      if ((lightest / sum) * width < MIN_WIDTH) break;
      const rowHeight = (sum / total) * height;
      if (rowHeight < minHeight) continue;
      let cost = best[start]!.cost;
      for (const tile of tiles.slice(start, end)) {
        const ratio = ((tile.weight / sum) * width) / rowHeight;
        cost += Math.max(ratio, 1 / ratio);
      }
      if (cost < choice.cost) choice = { cost, start };
    }
    best.push(choice);
  }
  if (best[tiles.length]!.cost === Infinity) return null;
  const starts: number[] = [];
  for (let end = tiles.length; end > 0; end = best[end]!.start) starts.unshift(best[end]!.start);
  let y = 0;
  return starts.flatMap((start, index) => {
    const row = tiles.slice(start, starts[index + 1]);
    const sum = row.reduce((part, { weight }) => part + weight, 0);
    const rowHeight = (sum / total) * height;
    const top = y;
    y += rowHeight;
    let x = 0;
    return row.map(({ weight }) => {
      const box = { x, y: top, width: (weight / sum) * width, height: rowHeight };
      x += box.width;
      return box;
    });
  });
}

export interface FoxMapLayout {
  readonly tiles: ReadonlyArray<Box & { readonly module: FoxMapModule }>;
  /** How many modules got no tile because it would be too small to read. */
  readonly hidden: number;
}

/**
 * Tiles in rank order, larger for more symbols. The square root and the least weight keep one
 * large module from hiding the others. Modules in `keep` get a tile before more important ones do.
 */
export function foxMapLayout(input: {
  readonly modules: ReadonlyArray<FoxMapModule>;
  /** How many checkouts change a module. */
  readonly changed: ReadonlyMap<string, number>;
  readonly keep: ReadonlySet<string>;
  readonly width: number;
  readonly height: number;
}): FoxMapLayout {
  const { modules, changed, keep, width, height } = input;
  if (modules.length === 0 || width <= 0 || height <= 0) return { tiles: [], hidden: 0 };
  const byNeed = [...modules].sort(
    (left, right) => Number(keep.has(right.id)) - Number(keep.has(left.id)),
  );
  for (let count = modules.length; ; count--) {
    const shown = new Set(byNeed.slice(0, count));
    const placed = modules.filter((module) => shown.has(module));
    const weights = placed.map(({ symbols }) => Math.sqrt(Math.max(1, symbols)));
    const largest = Math.max(...weights);
    const boxes = layoutRows(
      placed.map(({ id }, index) => {
        const marks = Math.min(MARKS, changed.get(id) ?? 0);
        const least = largest * (marks > 0 ? LEAST_MARKED_WEIGHT : LEAST_WEIGHT);
        return {
          weight: Math.max(weights[index]!, least),
          minHeight: MIN_HEIGHT + marks * FOX_MAP_MARK_HEIGHT,
        };
      }),
      width,
      height,
    );
    if (boxes === null && count > 1) continue;
    return {
      tiles: placed.map((module, index) => ({
        module,
        ...(boxes?.[index] ?? { x: 0, y: 0, width, height }),
      })),
      hidden: modules.length - count,
    };
  }
}

/** How many modules the project has. Fox lists only the first ones and says the total in a note. */
export function foxMapModuleCount({ modules, coverage }: FoxMapResult): number {
  for (const note of coverage.notes) {
    const total = /^\d+ of (\d+) modules are listed/.exec(note)?.[1];
    if (total !== undefined) return Math.max(modules.length, Number(total));
  }
  return modules.length;
}

/** The checkouts that change files in each module, by module id. */
export function foxMapChanges(checkouts: ReadonlyArray<FoxMapCheckout>) {
  const changes = new Map<string, Array<{ checkout: FoxMapCheckout; files: number }>>();
  for (const checkout of checkouts) {
    for (const { id, files } of checkout.modules) {
      const rows = changes.get(id);
      if (rows) rows.push({ checkout, files });
      else changes.set(id, [{ checkout, files }]);
    }
  }
  return changes;
}

/** The modules one module calls and is called by, those with the most proven calls first. */
export function foxModuleCalls({ edges }: Pick<FoxMapResult, "edges">, id: string) {
  const side = (from: "from" | "to", other: "from" | "to") =>
    edges
      .filter((edge) => edge[from] === id && edge[other] !== id)
      .map((edge) => ({ id: edge[other], calls: edge.calls, guessed: edge.calls - edge.certain }))
      .sort(
        (left, right) =>
          right.calls - right.guessed - (left.calls - left.guessed) ||
          right.calls - left.calls ||
          (left.id < right.id ? -1 : 1),
      );
  return { calls: side("from", "to"), calledBy: side("to", "from") };
}

/**
 * A colour slot per checkout, taken from its name so that it survives a refresh. Names that share
 * a slot move to the next free one; slots repeat only when there are more names than slots.
 */
export function foxCheckoutSlots(
  names: ReadonlyArray<string>,
  slots: number,
): ReadonlyMap<string, number> {
  const taken = new Map<string, number>();
  const used = new Set<number>();
  for (const name of [...names].sort()) {
    let slot = 0;
    for (const character of name) slot = (slot * 31 + character.codePointAt(0)!) % slots;
    if (used.size < slots) while (used.has(slot)) slot = (slot + 1) % slots;
    used.add(slot);
    taken.set(name, slot);
  }
  return taken;
}
