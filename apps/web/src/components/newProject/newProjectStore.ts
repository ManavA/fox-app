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

export const useIsNamingProject = (draftId: DraftId | null) =>
  useNewProjectRequest(({ request }) => request !== null && request.draftId === draftId);
