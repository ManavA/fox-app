import { useState } from "react";

import { useUiStateStore } from "../../uiStateStore";
import { resolveThreadLastVisitedAt } from "../Sidebar.logic";
import type { MessagesTimelineRow } from "./MessagesTimeline.logic";

/** When the person last saw the thread before this opening. Showing the thread moves the stored time at once. */
export function useLastReadAtOpening(
  key: string | null,
  thread: { readonly lastVisitedAt?: string | null | undefined } | null | undefined,
): string | undefined {
  const localVisit = useUiStateStore((state) =>
    key === null ? undefined : state.threadLastVisitedAtById[key],
  );
  const [opening, setOpening] = useState<{ key: string; readAt: string | undefined } | null>(null);
  if (key === null || !thread) return undefined;
  if (opening?.key === key) return opening.readAt;
  const readAt = resolveThreadLastVisitedAt(thread.lastVisitedAt, localVisit);
  setOpening({ key, readAt });
  return readAt;
}

/** The first row an agent added after the person last looked, when they saw a row before it. */
export function firstNewRowId(
  rows: ReadonlyArray<MessagesTimelineRow>,
  readAt: string | undefined,
): string | null {
  if (readAt === undefined) return null;
  const readAtMs = Date.parse(readAt);
  const index = rows.findIndex(
    (row) =>
      row.createdAt !== null &&
      Date.parse(row.createdAt) > readAtMs &&
      row.kind !== "working" &&
      row.kind !== "thinking" &&
      row.kind !== "worktree-setup" &&
      !(row.kind === "message" && row.message.role === "user"),
  );
  return index > 0 ? rows[index]!.id : null;
}
