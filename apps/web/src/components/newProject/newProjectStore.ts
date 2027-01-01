import { create } from "zustand";

import type { DraftId } from "../../composerDraftStore";

interface NewProjectRequest {
  /** The new chat the project is for; null on the page shown while there is no project. */
  readonly draftId: DraftId | null;
  readonly name: string;
}

export const useNewProjectRequest = create<{ readonly request: NewProjectRequest | null }>(() => ({
  request: null,
}));

export const askForNewProject = (draftId: DraftId | null, name = "") =>
  useNewProjectRequest.setState({ request: { draftId, name } });

export const finishNewProject = () => useNewProjectRequest.setState({ request: null });

/** Moves to the name field. True while the new chat waits for the name of its project. */
export function returnToNewProjectName(draftId: DraftId | null): boolean {
  if (draftId === null || useNewProjectRequest.getState().request?.draftId !== draftId)
    return false;
  document.querySelector<HTMLElement>("[data-new-project-form] input")?.focus();
  return true;
}

export const useIsNamingProject = (draftId: DraftId | null) =>
  useNewProjectRequest(({ request }) => request !== null && request.draftId === draftId);
