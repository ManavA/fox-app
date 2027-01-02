import { useRouter, type AnyRouter, type HistoryState } from "@tanstack/react-router";

import { readWorkspaceStartupTab } from "../../workspaceLayoutStore";
import { GUEST_PAGE_PATH } from "../../guestPage";
import { withoutAssistantCitationHash } from "../../lib/assistantCitationNavigation";
import {
  resolveThreadRouteRef,
  resolveThreadRouteTarget,
  type ThreadRouteTarget,
} from "../../threadRoutes";

/** These pages open over the last main-app view. */
export function isAppModalPage(pathname: string) {
  return (
    pathname.startsWith("/settings/") ||
    /^\/(settings|usage|bots|scheduled-tasks|memory|help|walkthrough)\/?$/.test(pathname)
  );
}

export function isSidebarUtilityPage(pathname: string) {
  return (
    pathname.startsWith("/projects/") ||
    /^\/(pull-requests|issues|workflows|wrapped)\/?$/.test(pathname)
  );
}

// Pages the root route always renders without the app shell, so they are never
// a page to return to. Other paths seen before auth or on a prompt-link landing
// are still recorded; they are real app URLs, so returning to one is harmless.
const SHELL_LESS_PATHS = new Set([
  "/pair",
  "/connect",
  "/connect-agent",
  "/approve-agent",
  GUEST_PAGE_PATH,
]);

export function isShellLessPage(pathname: string) {
  return SHELL_LESS_PATHS.has(pathname);
}

const isImporterPage = (pathname: string) => /^\/welcome\/?$/.test(pathname);

type WorkspaceRouteState = Pick<HistoryState, "workspaceEmpty" | "workspacePrimary">;
let mainAppLocation: Pick<AppModalReturnLocation, "href" | "state"> | null = null;

function workspaceRouteState({
  workspaceEmpty,
  workspacePrimary,
}: HistoryState): WorkspaceRouteState {
  return {
    ...(workspaceEmpty === undefined ? {} : { workspaceEmpty }),
    ...(workspacePrimary === undefined ? {} : { workspacePrimary }),
  };
}
interface AppModalReturnLocation {
  readonly href: string;
  readonly state: WorkspaceRouteState;
  readonly historyIndex: number;
  /** Whether the history entry is exactly `href`, so it can be stepped back to. */
  readonly isHistoryEntry: boolean;
  readonly threadTarget: ThreadRouteTarget | null;
  /** The project importer opened from Settings, directly over its entries. */
  readonly isImporterOverAppModal: boolean;
}
// Pages a modal can return to, in history order; the last one is under the current entry. A
// stack, because a page opened from a modal (the project importer) can be left back to that modal.
let appModalReturnLocations: AppModalReturnLocation[] = [];
let initialHistoryIndex = 0;
let appModalEntryKeys: string[] = [];
// Modal entries left as forward history when a modal closed on the document's first entry. Kept
// in session storage because going Back past that entry and Forward again reloads the document.
const DISMISSED_APP_MODAL_ENTRIES_KEY = "t3code:dismissed-app-modal-entries";

const REMEMBERED_THREAD_KEY = "t3code:last-open-thread";
let startupThread: ReturnType<typeof readRememberedThread> = null;
let startupWorkspaceTab: ReturnType<typeof readWorkspaceStartupTab> = null;

export function readRememberedThread() {
  try {
    const params: unknown = JSON.parse(localStorage.getItem(REMEMBERED_THREAD_KEY) ?? "null");
    if (
      params &&
      typeof params === "object" &&
      "environmentId" in params &&
      typeof params.environmentId === "string" &&
      "threadId" in params &&
      typeof params.threadId === "string"
    ) {
      return resolveThreadRouteRef({
        environmentId: params.environmentId,
        threadId: params.threadId,
      });
    }
  } catch {}
  return null;
}

export function getStartupThread() {
  return startupThread;
}

export function getStartupWorkspaceTab() {
  return startupWorkspaceTab;
}

function readDismissedAppModalEntryKeys(): string[] {
  try {
    const keys: unknown = JSON.parse(
      sessionStorage.getItem(DISMISSED_APP_MODAL_ENTRIES_KEY) ?? "[]",
    );
    return Array.isArray(keys) ? keys.filter((key) => typeof key === "string") : [];
  } catch {
    return [];
  }
}

function dismissAppModalEntries(keys: readonly string[]) {
  const dismissed = [...readDismissedAppModalEntryKeys(), ...keys].slice(-50);
  try {
    sessionStorage.setItem(DISMISSED_APP_MODAL_ENTRIES_KEY, JSON.stringify(dismissed));
  } catch {}
}

/** Remembers where Settings, Usage, and the utility pages lead back to. */
export function startMainAppLocationTracking(
  router: AnyRouter,
  { rememberThread = false }: { readonly rememberThread?: boolean } = {},
): () => void {
  const { pathname: entryPath, href, state } = router.state.location;
  startupWorkspaceTab =
    rememberThread && href === "/" && !state.workspaceEmpty ? readWorkspaceStartupTab() : null;
  startupThread =
    rememberThread && (entryPath === "/" || isAppModalPage(entryPath))
      ? readRememberedThread()
      : null;
  initialHistoryIndex = router.state.location.state.__TSR_index;
  appModalReturnLocations = [];
  const record = () => {
    const { pathname } = router.state.location;
    if (isShellLessPage(pathname)) return;
    const historyIndex = router.state.location.state.__TSR_index;
    // A page at or after this entry was replaced or left by going back, so it is no longer
    // under the current entry.
    let replacedImporterOverAppModal = false;
    let replacedLocation: AppModalReturnLocation | undefined;
    while ((appModalReturnLocations.at(-1)?.historyIndex ?? Number.NaN) >= historyIndex) {
      const left = appModalReturnLocations.pop();
      if (left?.historyIndex === historyIndex) {
        replacedLocation = left;
        replacedImporterOverAppModal = left.isImporterOverAppModal;
      }
    }
    if (isAppModalPage(pathname)) {
      if (replacedLocation && !isImporterPage(replacedLocation.href.split(/[?#]/, 1)[0] ?? "")) {
        appModalReturnLocations.push({ ...replacedLocation, isHistoryEntry: false });
      }
      const key = router.state.location.state.__TSR_key;
      if (key) appModalEntryKeys.push(key);
      return;
    }
    const isOverAppModal = appModalEntryKeys.length > 0;
    appModalEntryKeys = [];
    const returnLocation = appModalReturnLocations.at(-1);
    // Leaving the importer forward closes Settings too: step back to the page Settings opened
    // over and push again, so the modal's entries are dropped as when Settings closes.
    if (
      replacedImporterOverAppModal &&
      !isImporterPage(pathname) &&
      returnLocation?.isHistoryEntry &&
      returnLocation.historyIndex >= initialHistoryIndex
    ) {
      const { href, state } = router.state.location;
      const unsubscribe = router.history.subscribe(() => {
        unsubscribe();
        void router.navigate({ href, state: workspaceRouteState(state) });
      });
      router.history.go(returnLocation.historyIndex - historyIndex);
      return;
    }
    const href = withoutAssistantCitationHash(router.state.location.href);
    const threadTarget = resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {});
    if (pathname !== "/") {
      startupThread = null;
      startupWorkspaceTab = null;
    }
    if (rememberThread && threadTarget?.kind === "server") {
      try {
        localStorage.setItem(REMEMBERED_THREAD_KEY, JSON.stringify(threadTarget.threadRef));
      } catch {}
    }
    const state = workspaceRouteState(router.state.location.state);
    appModalReturnLocations.push({
      href,
      state,
      historyIndex,
      isHistoryEntry: href === router.state.location.href,
      threadTarget,
      isImporterOverAppModal: isOverAppModal && isImporterPage(pathname),
    });
    if (!isSidebarUtilityPage(pathname)) mainAppLocation = { href, state };
  };
  record();
  // Forward onto a dismissed modal returns to the page it closed to instead of reopening it.
  const unsubscribeLoad = router.subscribe("onBeforeLoad", ({ fromLocation, toLocation }) => {
    const key = toLocation.state.__TSR_key;
    if (fromLocation && key && readDismissedAppModalEntryKeys().includes(key)) {
      router.history.go(fromLocation.state.__TSR_index - toLocation.state.__TSR_index);
    }
  });
  const unsubscribeResolved = router.subscribe("onResolved", record);
  return () => {
    unsubscribeLoad();
    unsubscribeResolved();
  };
}

/** The thread Settings or Usage opened over, for views mounted while the modal is open. */
export function getAppModalReturnThreadTarget() {
  return appModalReturnLocations.at(-1)?.threadTarget ?? null;
}

export function getAppModalReturnWorkspacePrimary() {
  return appModalReturnLocations.at(-1)?.state.workspacePrimary;
}

export function useNavigateToMainApp() {
  const router = useRouter();
  return () => navigateToMainApp(router);
}

/** Leaves a utility page for the last chat or start page. */
export function navigateToMainApp(router: AnyRouter) {
  return router.navigate(mainAppLocation ?? { href: "/" });
}

/** Leaves Settings or Usage for the page that opened it. */
export function useCloseAppModal() {
  const router = useRouter();
  return () => closeAppModal(router);
}

/** Leaves the page that is open over the chat, for controls that open nothing else. */
export function useLeaveOpenPage() {
  const router = useRouter();
  return () => {
    if (isAppModalPage(router.state.location.pathname)) void closeAppModal(router);
  };
}

/** Leaves the page at `path` when it is the open one: the control that opens a page also closes it. */
export function useLeavePage() {
  const router = useRouter();
  return (path: string, isSame: (search: Record<string, unknown>) => boolean = () => true) => {
    const { pathname, search } = router.state.location;
    if ((pathname !== path && !pathname.startsWith(`${path}/`)) || !isSame(search)) return false;
    void (isSidebarUtilityPage(pathname) ? navigateToMainApp(router) : closeAppModal(router));
    return true;
  };
}

export function closeAppModal(router: AnyRouter) {
  const returnLocation = appModalReturnLocations.at(-1);
  const { href, state } = returnLocation ?? { href: "/", state: {} };
  const returnIndex = returnLocation?.isHistoryEntry ? returnLocation.historyIndex : Number.NaN;
  const steps = router.state.location.state.__TSR_index - returnIndex;
  // Written as a negated comparison so a missing (NaN) history index also falls back to
  // client navigation.
  if (!(returnIndex >= initialHistoryIndex && steps > 0))
    return router.navigate({ href, state, replace: true });
  // Stepping back past this document's first entry reloads the page, so return to that entry
  // itself: the modal stays a forward stop rather than becoming a duplicate back stop.
  if (returnIndex === initialHistoryIndex) {
    dismissAppModalEntries(appModalEntryKeys);
    return router.history.go(-steps);
  }
  // Go back to the entry before the return page and push it again: only a push drops the
  // modal's entries from forward history, and reusing the old entry avoids a duplicate stop.
  const unsubscribe = router.history.subscribe(() => {
    unsubscribe();
    void router.navigate({ href, state });
  });
  router.history.go(-(steps + 1));
}
