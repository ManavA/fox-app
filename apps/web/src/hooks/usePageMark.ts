import { type RefObject, useLayoutEffect } from "react";

const marksByRoot = new WeakMap<HTMLElement, Map<string, number>>();

/** Lists `mark` in the root's `data-page-marks` until the returned function runs. */
export function addPageMark(root: HTMLElement, mark: string): () => void {
  const marks = marksByRoot.get(root) ?? new Map<string, number>();
  marksByRoot.set(root, marks);
  const count = (change: number) => {
    const next = (marks.get(mark) ?? 0) + change;
    if (next > 0) marks.set(mark, next);
    else marks.delete(mark);
    if (marks.size > 0) root.dataset.pageMarks = [...marks.keys()].join(" ");
    else delete root.dataset.pageMarks;
  };
  count(1);
  return () => count(-1);
}

/**
 * Lets styles anywhere on the page depend on a mounted element. A `:root:has()` rule would do the
 * same, but then every added or removed row restyles the whole page.
 */
export function usePageMark(ref: RefObject<HTMLElement | null>, mark: string | undefined) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the document root is outside React
  useLayoutEffect(() => {
    const root = ref.current?.ownerDocument.documentElement;
    if (root && mark !== undefined) return addPageMark(root, mark);
  }, [ref, mark]);
}
