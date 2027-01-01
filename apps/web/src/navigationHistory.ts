import type { RouterHistory } from "@tanstack/react-router";
import { parseScopedProjectKey } from "@t3tools/client-runtime/environment";
import { useSyncExternalStore } from "react";
import {
  DraftId,
  composerDraftHasUserContent,
  resolveComposerDraftKey,
  resolveLiveComposerDraftTarget,
  useComposerDraftStore,
} from "./composerDraftStore";
import { readProject, readThreadShell, useQuietThreadShells } from "./state/entities";
import { resolveThreadRouteRef } from "./threadRoutes";

export type HistoryDirection = "back" | "forward";
type HistoryPlace = { id: string; title: string };
type HistoryDestination = HistoryPlace & { key: string };

export function historyDestinations(
  entries: readonly { key: string; url: string | null }[],
  currentIndex: number,
  direction: HistoryDirection,
  resolve: (url: string) => HistoryPlace | null,
): HistoryDestination[] {
  const seen = new Set<string>();
  const currentUrl = entries[currentIndex]?.url;
  const current = currentUrl ? resolve(currentUrl) : null;
  if (current) seen.add(current.id);
  const step = direction === "back" ? -1 : 1;
  const destinations: HistoryDestination[] = [];
  for (
    let index = currentIndex + step;
    index >= 0 && index < entries.length && destinations.length < 10;
    index += step
  ) {
    const entry = entries[index]!;
    const place = entry.url ? resolve(entry.url) : null;
    if (!place || seen.has(place.id)) continue;
    seen.add(place.id);
    destinations.push({ ...place, key: entry.key });
  }
  return destinations;
}

const UTILITY_PATHS = [
  "/issues",
  "/pull-requests",
  "/usage",
  "/bots",
  "/scheduled-tasks",
  "/memory",
  "/help",
  "/workflows",
  "/wrapped",
];

function resolveHistoryPlace(
  href: string,
  utilityTitle: (path: string) => string,
): HistoryPlace | null {
  const url = new URL(href);
  if (url.origin !== window.location.origin) return null;
  const path = url.pathname.replace(/\/$/u, "");
  if (UTILITY_PATHS.includes(path)) {
    return { id: path, title: utilityTitle(path) };
  }
  try {
    const parts = path.split("/").map(decodeURIComponent);
    if (parts.length === 5 && parts[1] === "linked") {
      const ref = resolveThreadRouteRef({ environmentId: parts[3], threadId: parts[4] });
      const thread = ref && readThreadShell(ref);
      if (thread?.deletedAt) return null;
      return { id: path, title: thread?.title || utilityTitle("/linked") };
    }
    if (parts.length !== 3 || parts[1] === "settings") return null;
    const [, environmentId, threadId] = parts;
    if (environmentId === "projects") {
      const project = threadId ? parseScopedProjectKey(threadId) : null;
      const title = (project && readProject(project)?.title) || utilityTitle(path);
      return { id: path, title };
    }
    if (environmentId === "draft") {
      const target = resolveLiveComposerDraftTarget(DraftId.make(threadId!));
      if (!target) return null;
      if (typeof target !== "string") {
        const thread = readThreadShell(target);
        return thread && thread.deletedAt === null
          ? {
              id: `/${encodeURIComponent(target.environmentId)}/${encodeURIComponent(target.threadId)}`,
              title: thread.title,
            }
          : null;
      }
      const store = useComposerDraftStore.getState();
      const key = resolveComposerDraftKey(store, target);
      const draft = key ? store.draftsByThreadKey[key] : undefined;
      if (!composerDraftHasUserContent(draft)) return null;
      const title = draft?.prompt.trim().split("\n")[0] || utilityTitle("/draft");
      return { id: path, title };
    }
    const ref = resolveThreadRouteRef({ environmentId, threadId });
    const thread = ref && readThreadShell(ref);
    return thread && thread.deletedAt === null ? { id: path, title: thread.title } : null;
  } catch (error) {
    if (error instanceof URIError) return null;
    throw error;
  }
}

function subscribeToNavigationHistory(onChange: () => void): () => void {
  window.navigation?.addEventListener("currententrychange", onChange);
  return () => window.navigation?.removeEventListener("currententrychange", onChange);
}

function readDestinations(direction: HistoryDirection, utilityTitle = (path: string) => path) {
  const navigation = window.navigation;
  if (!navigation?.currentEntry) return [];
  return historyDestinations(
    navigation.entries(),
    navigation.currentEntry.index,
    direction,
    (url) => resolveHistoryPlace(url, utilityTitle),
  );
}

export function canNavigateHistory(direction: HistoryDirection): boolean {
  return readDestinations(direction).length > 0;
}

/** Moves still under way: the page they should end on, and how many have not landed yet. */
interface PendingMoves {
  index: number;
  outstanding: number;
}
// Quick presses count from where the last one leads, not from the page still shown.
let pendingMoves: PendingMoves | null = null;

// A move to another document never settles here, and Back can restore this one from cache.
const forgetPendingMoves = () => {
  pendingMoves = null;
};

function traverseToIndex(index: number): NavigationResult | null {
  const { navigation } = window;
  const offset = index - (navigation.currentEntry?.index ?? Number.NaN);
  // Usually one step, which needs no copy of the whole entry list.
  if (offset === -1) return navigation.canGoBack ? navigation.back() : null;
  if (offset === 1) return navigation.canGoForward ? navigation.forward() : null;
  const entry = navigation.entries()[index];
  return entry ? navigation.traverseTo(entry.key) : null;
}

function trackMove(moves: PendingMoves, { committed, finished }: NavigationResult) {
  moves.outstanding += 1;
  const settle = (landed: NavigationHistoryEntry | null) => {
    moves.outstanding -= 1;
    if (pendingMoves !== moves || moves.outstanding > 0) return;
    // Going back to a page whose move is still under way joins that move, so a later one can win.
    // Any other navigation since then is newer than these presses and keeps its page.
    const correction =
      landed && landed === window.navigation.currentEntry && landed.index !== moves.index
        ? traverseToIndex(moves.index)
        : null;
    if (correction) trackMove(moves, correction);
    else pendingMoves = null;
  };
  // Both reject when another navigation replaces this one.
  committed?.then(settle, () => settle(null));
  finished?.catch(() => undefined);
}

/**
 * `window.history` also steps through the pages an embedded HTML file visited, so a link followed
 * in one would use up a step. The Navigation API only moves between the app's own pages. Returns
 * false when it knows no page that far away.
 */
function moveThroughAppPages(delta: number): boolean {
  if (!("navigation" in window)) return false;
  const from = pendingMoves?.index ?? window.navigation.currentEntry?.index ?? Number.NaN;
  const result = traverseToIndex(from + delta);
  if (!result) return false;
  pendingMoves ??= { index: from, outstanding: 0 };
  pendingMoves.index = from + delta;
  window.addEventListener("pageshow", forgetPendingMoves, { once: true });
  trackMove(pendingMoves, result);
  return true;
}

export function navigateHistory(direction: HistoryDirection) {
  const { navigation } = window;
  if (!navigation) {
    if (direction === "back") window.history.back();
    else window.history.forward();
    return;
  }
  // Quick presses go on from the chat the last one leads to.
  const from = pendingMoves?.index ?? navigation.currentEntry?.index;
  if (from === undefined) return;
  const entries = navigation.entries();
  const target = historyDestinations(entries, from, direction, (url) =>
    resolveHistoryPlace(url, (path) => path),
  )[0];
  if (target) moveThroughAppPages(entries.findIndex((entry) => entry.key === target.key) - from);
}

/** Makes the router count its steps in the app's own pages, as its history indexes do. */
export function skipEmbeddedPages(history: RouterHistory): RouterHistory {
  const { go, back, forward } = history;
  history.go = (delta, options) => {
    if (!moveThroughAppPages(delta)) go(delta, options);
  };
  history.back = (options) => {
    if (!moveThroughAppPages(-1)) back(options);
  };
  history.forward = (options) => {
    if (!moveThroughAppPages(1)) forward(options);
  };
  return history;
}

export function navigateToHistoryDestination(key: string) {
  const traversal = window.navigation?.traverseTo(key);
  if (!traversal) return;
  void Promise.all([traversal.committed, traversal.finished]).catch(() => {});
}

export function useNavigationDestinations(
  direction: HistoryDirection,
  utilityTitle: (path: string) => string,
): HistoryDestination[] {
  useQuietThreadShells();
  useSyncExternalStore(subscribeToNavigationHistory, () => window.navigation?.currentEntry?.id);
  return readDestinations(direction, utilityTitle);
}
