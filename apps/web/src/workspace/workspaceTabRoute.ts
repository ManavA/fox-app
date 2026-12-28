import { useComposerDraftStore } from "../composerDraftStore";
import { buildThreadRouteParams } from "../threadRoutes";
import { workspaceTabFocus, type WorkspaceTab } from "./workspaceLayout";

export function workspaceTabRoute(tab: WorkspaceTab) {
  const drafts = useComposerDraftStore.getState();
  if (tab.draftId !== undefined && drafts.getDraftSession(tab.draftId)) {
    return { to: "/draft/$draftId", params: { draftId: tab.draftId } } as const;
  }
  return {
    to: "/$environmentId/$threadId",
    params: buildThreadRouteParams(workspaceTabFocus(tab).address),
    state: { workspacePrimary: tab.thread },
  } as const;
}
