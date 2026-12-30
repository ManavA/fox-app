import { createDecisionEngineEnvironmentAtoms } from "@t3tools/client-runtime/state/decisionEngine";

import { connectionAtomRuntime } from "../connection/runtime";

export const decisionEngineEnvironment =
  createDecisionEngineEnvironmentAtoms(connectionAtomRuntime);
