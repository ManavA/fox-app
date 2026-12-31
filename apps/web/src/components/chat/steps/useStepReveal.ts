import type { LegendListRef } from "@legendapp/list/react";
import { type RefObject, useEffect } from "react";

import type { TimelineEntry } from "../../../session-logic";
import type { MessagesTimelineRow } from "../MessagesTimeline.logic";
import { useStepsStore } from "./stepsStore";

/** Whether the bar stands at a chosen step here, which holds the chat still. */
export const useStepShown = (threadKey: string) =>
  useStepsStore(({ open }) => open?.threadKey === threadKey && open.itemId !== null);

/** The timeline entry of the step the bar stands at, while the bar is open in this chat. */
export function useStepEntryId(
  threadKey: string,
  entries: ReadonlyArray<TimelineEntry>,
): string | undefined {
  const itemId = useStepsStore(({ open }) => (open?.threadKey === threadKey ? open.itemId : null));
  if (itemId === null) return undefined;
  return entries.find(
    (entry) =>
      (entry.kind === "work" && entry.entry.projectedItem?.sourceItemId === itemId) ||
      entry.id === itemId,
  )?.id;
}

const MAX_SCROLL_PASSES = 12;

/** Follows the bar without animation, since dragging passes many steps a second. */
export function useScrollToStep(
  rows: ReadonlyArray<MessagesTimelineRow>,
  entryId: string | undefined,
  listRef: RefObject<LegendListRef | null>,
  leaveEnd: () => void,
) {
  const index =
    entryId === undefined
      ? -1
      : rows.findIndex(
          (row) =>
            row.id === entryId ||
            (row.kind === "work" && row.groupedEntries.some((entry) => entry.id === entryId)),
        );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the list's DOM to the step the bar was moved to
  useEffect(() => {
    if (index === -1) return;
    leaveEnd();
    let frame = 0;
    let lastTop: number | undefined;
    // Rows the fold just opened are measured after they are first laid out, which moves the target.
    const settle = (passes: number) => {
      void listRef.current?.scrollToIndex({ index, animated: false, viewPosition: 0.4 });
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => {
          const top = document.querySelector("[data-step-shown]")?.getBoundingClientRect().top;
          const settled = top !== undefined && top === lastTop;
          lastTop = top;
          if (!settled && passes > 1) settle(passes - 1);
        });
      });
    };
    settle(MAX_SCROLL_PASSES);
    return () => cancelAnimationFrame(frame);
  }, [index, listRef, leaveEnd]);
}
