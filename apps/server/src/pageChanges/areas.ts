import type { PageChangeArea, PageRect } from "@t3tools/contracts/pageChanges";

/** How much emptier than its parts a joined mark may be. */
const MAX_LOOSENESS = 4;

const size = (rect: PageRect) => rect.width * rect.height;

const around = (a: PageRect, b: PageRect): PageRect => {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  };
};

const touch = (a: PageRect, b: PageRect) =>
  a.x <= b.x + b.width && b.x <= a.x + a.width && a.y <= b.y + b.height && b.y <= a.y + a.height;

function join(a: PageChangeArea, b: PageChangeArea): PageChangeArea | null {
  if (a.before === null || a.after === null || b.before === null || b.after === null) return null;
  const after = around(a.after, b.after);
  const sameElement = a.element !== null && a.element.selector === b.element?.selector;
  const close = size(after) <= MAX_LOOSENESS * (size(a.after) + size(b.after));
  if (!touch(a.after, b.after) && !(sameElement && close)) return null;
  const larger = size(a.after) >= size(b.after) ? a : b;
  return { before: around(a.before, b.before), after, element: larger.element };
}

/** One mark per changed thing: joins marks that overlap and marks on the same element. */
export function joinAreas(areas: ReadonlyArray<PageChangeArea>): ReadonlyArray<PageChangeArea> {
  const joined: PageChangeArea[] = [];
  for (let area of areas) {
    for (let index = 0; index < joined.length; index++) {
      const both = join(joined[index]!, area);
      if (both === null) continue;
      joined.splice(index, 1);
      area = both;
      index = -1;
    }
    joined.push(area);
  }
  return joined;
}
