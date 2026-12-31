import type { PageViewChange } from "@t3tools/contracts/pageChanges";

export interface ComparedPage {
  readonly path: string;
  /** Null when the page has no title of its own; the caller names it. */
  readonly title: string | null;
  readonly views: ReadonlyArray<PageViewChange>;
  readonly changes: number;
}

export const isPhoneView = (view: PageViewChange) => view.width < 600;

export const isChangedView = ({ state }: PageViewChange) =>
  state === "changed" || state === "added" || state === "removed";

/** One entry per page, in the order they were compared, with light before dark. */
export function pagesOf(views: ReadonlyArray<PageViewChange>): ReadonlyArray<ComparedPage> {
  const paths = [...new Set(views.map((view) => view.path))];
  const pages = paths.map((path) => {
    const own = views
      .filter((view) => view.path === path)
      .toSorted((a, b) =>
        a.scheme === b.scheme ? a.width - b.width : a.scheme === "light" ? -1 : 1,
      );
    return {
      path,
      title: own.map((view) => view.title.trim()).find((title) => title !== "") ?? null,
      views: own,
      changes: own.filter(isChangedView).length,
    };
  });
  return pages.map((page) =>
    pages.some((other) => other !== page && other.title === page.title)
      ? { ...page, title: null }
      : page,
  );
}

/** The next changed view in that direction, also from a view without a change. */
export function changedViewFrom(
  views: ReadonlyArray<PageViewChange>,
  current: PageViewChange,
  by: 1 | -1,
): PageViewChange | undefined {
  const at = views.indexOf(current);
  return by === 1
    ? views.slice(at + 1).find(isChangedView)
    : views.slice(0, at).findLast(isChangedView);
}
