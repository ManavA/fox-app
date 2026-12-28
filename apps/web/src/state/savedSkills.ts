import {
  createSavedSkillsEnvironmentAtoms,
  createSkillLearningEnvironmentAtoms,
} from "@t3tools/client-runtime/state/saved-skills";

import { connectionAtomRuntime } from "../connection/runtime";

export const savedSkillsEnvironment = createSavedSkillsEnvironmentAtoms(connectionAtomRuntime);

export const skillLearningEnvironment = createSkillLearningEnvironmentAtoms(connectionAtomRuntime);
