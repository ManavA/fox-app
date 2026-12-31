import { useSortable } from "@dnd-kit/sortable";

import { useMotionTiming } from "./useMotionTiming";

/** `useSortable` whose neighbours step aside with the app's one movement. */
export function useMotionSortable(options: Parameters<typeof useSortable>[0]) {
  const timing = useMotionTiming("move");
  return useSortable({ ...options, transition: timing.duration === 0 ? null : timing });
}
