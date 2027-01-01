import { tourSteps } from "~/components/tour/tour.logic";
import { saveTour, type Tour } from "~/components/tour/tourStore";

import { ENVIRONMENT_ID, PROJECT_ID } from "./fakeEnvironment";

/** Puts a person in the middle of the sample tour. */
export const openSampleTour = (place: Partial<Tour>) =>
  saveTour({
    environmentId: ENVIRONMENT_ID,
    projectId: PROJECT_ID,
    steps: tourSteps({
      hasGit: true,
      hasPanes: true,
      hasRoom: true,
      hasTwoAgents: true,
      hasNotes: true,
    }),
    example: false,
    step: "ask",
    part: 0,
    chats: [],
    chat: null,
    draft: null,
    isOpen: true,
    ...place,
  });
