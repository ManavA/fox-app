import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";
import { createTerminalEnvironmentAtoms } from "@t3tools/client-runtime/state/terminal";

import { connectionAtomRuntime } from "../connection/runtime";

export const displayedTerminalAtom = Atom.make<
  (ScopedThreadRef & { readonly terminalId: string }) | null
>(null).pipe(Atom.keepAlive);
export const terminalEnvironment = createTerminalEnvironmentAtoms(connectionAtomRuntime);
