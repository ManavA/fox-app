import type { RunFolds } from "@t3tools/client-runtime/work-log/run-folds";
import type { MessageId, RunId, RunAttemptId } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";
import { getLocalStorageItem, setLocalStorageItem } from "~/hooks/useLocalStorage";

export interface TimelineRunObservation {
  readonly threadKey: string | null;
  readonly hydrated: boolean;
  readonly runId: RunId | null;
}

export function observeTimelineRun(
  previous: TimelineRunObservation | null,
  input: TimelineRunObservation & {
    readonly queued: boolean;
    readonly messageId: MessageId | null;
  },
): { observation: TimelineRunObservation; anchorMessageId: MessageId | null } {
  const observation = {
    threadKey: input.threadKey,
    hydrated: input.hydrated,
    runId: input.queued ? null : input.runId,
  };
  if (previous?.threadKey !== input.threadKey || !previous.hydrated) {
    return { observation, anchorMessageId: null };
  }
  if (
    !input.hydrated ||
    input.runId === null ||
    input.queued ||
    previous.runId === input.runId ||
    input.messageId === null
  ) {
    return { observation: previous, anchorMessageId: null };
  }
  return { observation, anchorMessageId: input.messageId };
}

// Match the titlebar fade inset so draft promotion preserves the first row's position.
export const CHAT_TIMELINE_ANCHOR_OFFSET = 24;

export type TimelineScrollMode = "following-end" | "anchoring-new-turn" | "free-scrolling";

interface TimelineListMeasurementState {
  readonly data: readonly unknown[];
  readonly scroll: number;
  readonly scrollLength: number;
  readonly positionAtIndex: (index: number) => number | undefined;
  readonly sizeAtIndex: (index: number) => number | undefined;
}

function getRowBottom(state: TimelineListMeasurementState, index: number): number | null {
  const top = state.positionAtIndex(index);
  const height = state.sizeAtIndex(index);
  if (
    typeof top !== "number" ||
    typeof height !== "number" ||
    !Number.isFinite(top) ||
    !Number.isFinite(height)
  ) {
    return null;
  }

  return top + Math.max(1, height);
}

/**
 * The list's own content length includes the composer inset spacer, so this
 * measures from the last row instead. Unknown row positions or an unmeasured
 * viewport counts as fitting.
 */
export function timelineContentOverflowsViewport(
  state: TimelineListMeasurementState | undefined,
  input: { readonly composerInset: number; readonly anchorOffset: number },
): boolean {
  if (!state || !state.data || state.data.length === 0) {
    return false;
  }
  const scrollLength = state.scrollLength;
  if (typeof scrollLength !== "number" || !Number.isFinite(scrollLength) || scrollLength <= 0) {
    return false;
  }
  const lastIndex = state.data.length - 1;
  // Overflow can use an unmeasured tail's lower bound.
  const lastTop = state.positionAtIndex(lastIndex);
  const lastBottom =
    getRowBottom(state, lastIndex) ??
    (typeof lastTop === "number" && Number.isFinite(lastTop) ? lastTop + 1 : null);
  if (lastBottom === null) {
    return false;
  }
  const visibleScrollLength = Math.max(0, scrollLength - input.composerInset - input.anchorOffset);
  return lastBottom > visibleScrollLength;
}

export interface RememberedTimelinePosition {
  readonly rowId: string;
  readonly offsetWithinRow: number;
  readonly scrollOffset: number;
  readonly atEnd: boolean;
  readonly disclosures?: {
    readonly detailKey?: string;
    readonly collapsedRuns?: ReadonlySet<RunId>;
    readonly runs: RunFolds;
    readonly workGroups: ReadonlySet<string>;
    readonly attempts: ReadonlySet<RunAttemptId>;
    readonly workGroupState: {
      scrollPositions: Map<string, { readonly entryId: string; readonly offset: number }>;
      expandedEntries: Set<string>;
    };
  };
}

const rememberedTimelinePositions = new Map<string, RememberedTimelinePosition>();
const timelinePositionLimit = 100;
const positionStorageKey = "fox:desktop-chat-scroll:v1";
const storedPositions = Schema.Array(
  Schema.Tuple([
    Schema.String,
    Schema.Struct({
      rowId: Schema.String,
      offsetWithinRow: Schema.Finite,
      scrollOffset: Schema.Finite,
      atEnd: Schema.Boolean,
    }),
  ]),
);
let initialized = false;
let writeTimer: ReturnType<typeof setTimeout> | undefined;

function flushTimelinePositions() {
  clearTimeout(writeTimer);
  writeTimer = undefined;
  try {
    setLocalStorageItem(
      positionStorageKey,
      Array.from(
        rememberedTimelinePositions,
        ([key, { rowId, offsetWithinRow, scrollOffset, atEnd }]) =>
          [key, { rowId, offsetWithinRow, scrollOffset, atEnd }] as const,
      ),
      storedPositions,
    );
  } catch {
    // The in-memory anchors still work if storage is unavailable.
  }
}

function restoreTimelinePositions() {
  if (initialized || typeof window === "undefined" || !window.desktopBridge) return;
  initialized = true;
  try {
    const saved = getLocalStorageItem(positionStorageKey, storedPositions);
    for (const [key, position] of saved?.slice(-timelinePositionLimit) ?? []) {
      rememberedTimelinePositions.set(key, position);
    }
  } catch {
    // A damaged cache can be rebuilt as threads scroll.
  }
  window.addEventListener("pagehide", flushTimelinePositions);
}

export function readTimelinePosition(threadKey: string) {
  restoreTimelinePositions();
  return rememberedTimelinePositions.get(threadKey);
}

export function rememberTimelinePosition(
  threadKey: string,
  position: RememberedTimelinePosition,
  liveFollowEnabled: boolean,
) {
  restoreTimelinePositions();
  rememberedTimelinePositions.delete(threadKey);
  rememberedTimelinePositions.set(threadKey, {
    ...position,
    atEnd: liveFollowEnabled || position.atEnd,
  });
  if (rememberedTimelinePositions.size > timelinePositionLimit) {
    const oldest = rememberedTimelinePositions.keys().next().value;
    if (oldest !== undefined) rememberedTimelinePositions.delete(oldest);
  }
  if (initialized && writeTimer === undefined) writeTimer = setTimeout(flushTimelinePositions, 500);
}
