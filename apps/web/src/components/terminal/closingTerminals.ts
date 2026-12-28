import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";

import { appAtomRegistry } from "../../rpc/atomRegistry";

type ClosingCounts = ReadonlyMap<string, ReadonlyMap<string, number>>;

/**
 * The pending closes of each thread's terminals. The server lists a terminal until its close is
 * done, which an undo offer can delay, but for the person it is gone.
 */
export const closingTerminalsAtom = Atom.make<ClosingCounts>(new Map()).pipe(
  Atom.keepAlive,
  Atom.withLabel("web-closing-terminals"),
);

/** IDs a new terminal must not take until their pending closes settle. */
export function closingTerminalIds(threadRef: ScopedThreadRef): ReadonlyArray<string> {
  return [
    ...(appAtomRegistry.get(closingTerminalsAtom).get(scopedThreadKey(threadRef))?.keys() ?? []),
  ];
}

function countClose(threadRef: ScopedThreadRef, terminalId: string, change: 1 | -1): void {
  const key = scopedThreadKey(threadRef);
  const threads = new Map(appAtomRegistry.get(closingTerminalsAtom));
  const closing = new Map(threads.get(key));
  const count = (closing.get(terminalId) ?? 0) + change;
  if (count > 0) closing.set(terminalId, count);
  else closing.delete(terminalId);
  if (closing.size > 0) threads.set(key, closing);
  else threads.delete(key);
  appAtomRegistry.set(closingTerminalsAtom, threads);
}

// Lifecycle commands run in order, so a queued close ends whichever shell holds its ID by then.
export async function holdTerminalIdWhileClosing<A>(
  threadRef: ScopedThreadRef,
  terminalId: string,
  close: () => Promise<A>,
): Promise<A> {
  countClose(threadRef, terminalId, 1);
  try {
    return await close();
  } finally {
    countClose(threadRef, terminalId, -1);
  }
}
