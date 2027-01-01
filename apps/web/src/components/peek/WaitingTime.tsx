import { toServerClock } from "@t3tools/client-runtime/clock";
import { formatCompactRelativeTime } from "@t3tools/client-runtime/relative-time";
import { useGT, useMessages } from "gt-react";

import { useNowMinute } from "../../hooks/useNowMinute";
import type { AttentionItem } from "../../state/attention";

/** How long an item has waited, on the clock of the computer that began to wait. */
export function WaitingTime({ item }: { readonly item: Pick<AttentionItem, "since" | "ref"> }) {
  const gt = useGT();
  const m = useMessages();
  const now = Date.parse(`${useNowMinute()}:00.000Z`);
  if (item.since === undefined || !Number.isFinite(item.since)) return null;
  const time = formatCompactRelativeTime(
    new Date(item.since).toISOString(),
    m,
    toServerClock(item.ref.environmentId, now),
  );
  return (
    <span
      className="ms-auto shrink-0 ps-2 text-xs text-muted-foreground tabular-nums"
      aria-label={gt`Waiting for ${{ time }}`}
    >
      {time}
    </span>
  );
}
