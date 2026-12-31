import type { ScopedProjectRef } from "@t3tools/contracts/environment";

import { useComposerDraftStore } from "../composerDraftStore";
import { useThreadShell } from "../state/entities";
import { useShownThreadRouteTarget } from "./useShownThreadRouteTarget";

/** The project of the chat on screen, also while a page is open over it. */
export function useCurrentProjectRef(): ScopedProjectRef | null {
  const { shownTarget } = useShownThreadRouteTarget();
  const shell = useThreadShell(shownTarget?.kind === "server" ? shownTarget.threadRef : null);
  const draft = useComposerDraftStore((store) =>
    shownTarget?.kind === "draft" ? store.getDraftSession(shownTarget.draftId) : null,
  );
  const holder = shell ?? draft;
  return holder ? { environmentId: holder.environmentId, projectId: holder.projectId } : null;
}
