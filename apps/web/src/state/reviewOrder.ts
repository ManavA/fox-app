import { createReviewOrderAtoms } from "@t3tools/client-runtime/state/reviewOrder";

import { connectionAtomRuntime } from "../connection/runtime";

export const reviewOrderEnvironment = createReviewOrderAtoms(connectionAtomRuntime);
