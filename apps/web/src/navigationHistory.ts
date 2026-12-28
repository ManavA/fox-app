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

const UTILITY_PATHS = ["/issues", "/pull-requests", "/usage", "/workflows", "/wrapped"];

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

export function navigateHistory(direction: HistoryDirection) {
  if (!window.navigation) {
    if (direction === "back") window.history.back();
    else window.history.forward();
    return;
  }
  const target = readDestinations(direction)[0];
  if (target) navigateToHistoryDestination(target.key);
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
