import { createTerminalEnvironmentAtoms } from "@t3tools/client-runtime/state/terminal";

import { connectionAtomRuntime } from "../connection/runtime";
import { readTerminalColors } from "../terminalTheme";

export const terminalEnvironment = createTerminalEnvironmentAtoms(
  connectionAtomRuntime,
  readTerminalColors,
);
