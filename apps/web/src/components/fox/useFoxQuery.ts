import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as Atom from "effect/reactivity/Atom";
import { useEffect, useRef, useState } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";
import { useQuietThreadShellSelector } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";

const AUTOMATIC_REFRESH_MS = 20_000;

const finishedTurn = (shell: EnvironmentThreadShell | null) =>
  shell?.latestRun?.completedAt ?? null;

/**
 * One fox answer for a view of the tab. It loads when the view opens and again when the tab comes
 * back into sight or the thread finishes a turn, then at most every 20 seconds.
 */
export function useFoxQuery<A, E>(
  { threadRef, visible }: { readonly threadRef: ScopedThreadRef | null; readonly visible: boolean },
  query: (fresh: boolean) => Atom.Atom<AsyncResult.AsyncResult<A, E>> | null,
) {
  const [fresh, setFresh] = useState(false);
  const [opened, setOpened] = useState(visible);
  if (visible && !opened) setOpened(true);
  const firstAtom = opened ? query(false) : null;
  const freshAtom = opened ? query(true) : null;
  // Not every query can ask the server to skip its last answer.
  const single = firstAtom === freshAtom;
  const first = useEnvironmentQuery(firstAtom);
  const latest = useEnvironmentQuery(fresh && !single ? freshAtom : null);
  const current = fresh && !single ? latest : first;

  const askedAt = useRef(0);
  const refresh = useStableCallback(() => {
    askedAt.current = Date.now();
    if (single) first.refresh();
    else if (fresh) latest.refresh();
    else setFresh(true);
  });
  const turn = useQuietThreadShellSelector(threadRef, finishedTurn);
  const seen = useRef<{ visible: boolean; turn: string | null } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the fox CLI again when the tab comes into sight or the agent's turn ends
  useEffect(() => {
    if (!visible) {
      if (seen.current !== null) seen.current = { ...seen.current, visible: false };
      return;
    }
    const previous = seen.current;
    seen.current = { visible, turn: turn ?? previous?.turn ?? null };
    if (previous === null) {
      askedAt.current = Date.now();
      return;
    }
    if (previous.visible && (turn === null || turn === previous.turn)) return;
    const wait = Math.max(0, askedAt.current + AUTOMATIC_REFRESH_MS - Date.now());
    const timer = setTimeout(refresh, wait);
    return () => clearTimeout(timer);
  }, [visible, turn, refresh]);

  return {
    data: latest.data ?? first.data,
    failure: current.failure,
    error: current.error,
    isPending: first.isPending || latest.isPending,
    answeredAt: Math.max(first.dataUpdatedAt, latest.dataUpdatedAt),
    refresh,
  };
}
