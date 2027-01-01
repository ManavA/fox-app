import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
  OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import { isAttachmentOnlyBootstrapPrompt } from "@t3tools/shared/composerContextReferences";
import { queueJoinGroups } from "@t3tools/shared/queuedRuns";

import { moveQueuedRun } from "./QueuedRunOrder.ts";

type Projection = Pick<OrchestrationV2ThreadProjection, "runs" | "messages">;
type Content = Pick<OrchestrationV2ConversationMessage, "text" | "attachments" | "context">;

export interface JoinedRuns {
  readonly run: OrchestrationV2Run;
  readonly message: OrchestrationV2ConversationMessage;
  readonly content: Content;
  readonly others: ReadonlyArray<OrchestrationV2Run>;
}

function joinContent(contents: ReadonlyArray<Content>): Content {
  const texts = contents.map(({ text }) => text.trim());
  const written = texts.filter((text) => text !== "" && !isAttachmentOnlyBootstrapPrompt(text));
  const records = new Map(
    contents.flatMap(({ context }) =>
      (context?.records ?? []).map((record) => [record.contextId, record] as const),
    ),
  );
  return {
    text: written.length === 0 ? texts[0]! : written.join("\n\n"),
    attachments: [
      ...new Map(
        contents.flatMap(({ attachments }) => attachments.map((file) => [file.id, file] as const)),
      ).values(),
    ],
    ...(records.size === 0 ? {} : { context: { version: 1, records: [...records.values()] } }),
  };
}

/** The asked messages as few long ones, in queue order. */
export function planQueueJoin(
  projection: Projection,
  asked: ReadonlySet<OrchestrationV2Run["id"]>,
): ReadonlyArray<JoinedRuns> {
  return queueJoinGroups(projection, asked).map((parts) => ({
    ...parts[0]!,
    content: joinContent(parts.map(({ message }) => message)),
    others: parts.slice(1).map(({ run }) => run),
  }));
}

/** The joined messages back behind the one that carried them. Returns changed runs. */
export function splitQueuedRun(
  runs: ReadonlyArray<OrchestrationV2Run>,
  carrier: OrchestrationV2Run,
  joined: ReadonlyArray<OrchestrationV2Run>,
): ReadonlyArray<OrchestrationV2Run> {
  const changed = new Map<OrchestrationV2Run["id"], OrchestrationV2Run>();
  const current = runs.filter((run) => !joined.some(({ id }) => id === run.id));
  let next = current
    .filter((run) => run.status === "queued" && run.id !== carrier.id)
    .toSorted((a, b) => (a.queuePosition ?? a.ordinal) - (b.queuePosition ?? b.ordinal))
    .find((run) => (run.queuePosition ?? run.ordinal) > (carrier.queuePosition ?? carrier.ordinal));
  for (const run of joined.toReversed()) {
    const back: OrchestrationV2Run = {
      ...run,
      status: "queued",
      completedAt: null,
      queuePosition: null,
      queueHeld: carrier.queueHeld === true,
      ...(carrier.queueHeldReason === undefined
        ? {}
        : { queueHeldReason: carrier.queueHeldReason }),
    };
    current.push(back);
    changed.set(back.id, back);
    for (const moved of moveQueuedRun(current, back, next)) {
      changed.set(moved.id, moved);
      current[current.findIndex(({ id }) => id === moved.id)] = moved;
    }
    next = current.find((entry) => entry.id === back.id);
  }
  return [...changed.values()];
}
