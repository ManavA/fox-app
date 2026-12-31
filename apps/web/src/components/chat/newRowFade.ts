import { useLayoutEffect, useRef } from "react";

import { motionTiming } from "../../motion";

interface Row {
  readonly id: string;
  readonly kind: string;
}

const TAIL = 40;

/** Rows added at the end since the last render of the same chat; none for a chat just opened. */
export function rowsAddedAtEnd(before: readonly Row[], after: readonly Row[]): string[] {
  const known = new Set(before.slice(-TAIL).map((row) => row.id));
  const added: string[] = [];
  for (const row of after.slice(-TAIL).toReversed()) {
    if (known.has(row.id)) {
      // The working line stays last while rows come in above it.
      if (row.kind === "working") continue;
      return added;
    }
    added.push(row.id);
  }
  return [];
}

export function useNewRowFade(rows: readonly Row[], chat: string, list: HTMLElement | null): void {
  const last = useRef({ chat, rows });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- animates list rows after they are in the page
  useLayoutEffect(() => {
    const before = last.current;
    last.current = { chat, rows };
    if (before.chat !== chat || before.rows === rows) return;
    const added = rowsAddedAtEnd(before.rows, rows);
    if (added.length === 0) return;
    // The virtual list places new rows in its own layout effects, before this frame is drawn.
    requestAnimationFrame(() => {
      const timing = motionTiming("fade");
      if (timing.duration === 0) return;
      for (const id of added) {
        list
          ?.querySelector(`[data-timeline-row-id="${CSS.escape(id)}"]`)
          ?.animate({ opacity: [0, 1] }, timing);
      }
    });
  }, [chat, list, rows]);
}
