import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { TerminalColors } from "@t3tools/contracts/terminal";
import * as Atom from "effect/reactivity/Atom";
import { createTerminalEnvironmentAtoms } from "@t3tools/client-runtime/state/terminal";

import { connectionAtomRuntime } from "../connection/runtime";

export const displayedTerminalAtom = Atom.make<
  (ScopedThreadRef & { readonly terminalId: string }) | null
>(null).pipe(Atom.keepAlive);

let shownColors: TerminalColors | undefined;
/** Tells terminals what the app shows them in. */
export const setTerminalColors = ({ foreground, background }: TerminalColors) => {
  shownColors = { foreground, background };
};
export const terminalEnvironment = createTerminalEnvironmentAtoms(
  connectionAtomRuntime,
  () => shownColors,
);
