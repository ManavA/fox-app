import { createComputerControlEnvironmentAtoms } from "@t3tools/client-runtime/state/computerControl";

import { connectionAtomRuntime } from "../connection/runtime";

export const computerControlEnvironment =
  createComputerControlEnvironmentAtoms(connectionAtomRuntime);
