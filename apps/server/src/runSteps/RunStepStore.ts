import { type RunId, type ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2Checkpoint,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import type { RunStep } from "@t3tools/contracts/runSteps";
import { commandIndicatesFailure } from "@t3tools/shared/toolOutput";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { WORKSPACE_PREPARATION_INPUT } from "../orchestration-v2/threadHistoryPaging.ts";
import { permanentEffect } from "./permanentEffect.ts";

type SnapshotRef = OrchestrationV2Checkpoint["ref"];

/** The item id of the row that names a run's start. */
export const RUN_START = "";
/** A run with more steps shows its newest ones. */
const LISTED_STEPS = 2_000;

export interface SnapshotRecord {
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly itemId: string;
  readonly seq: number;
  readonly cwd: string;
  readonly state: "saved" | "same" | "removed" | "unsaved";
  readonly reason: NonNullable<RunStep["unsavedReason"]> | null;
  /** On a `same` row, the earlier snapshot that still holds. */
  readonly ref: SnapshotRef | null;
  readonly sharedWith: number;
  readonly changedFiles: number;
  readonly additions: number;
  readonly deletions: number;
  readonly newBytes: number;
  readonly capturedAt: number;
}

export interface StepRow {
  readonly itemId: TurnItemId;
  readonly kind: RunStep["kind"];
  readonly label: string;
  readonly running: boolean;
  readonly failed: boolean;
  readonly exitCode: number | null;
  readonly endedAt: number | undefined;
  readonly permanent: RunStep["permanent"];
}

const STEP_KINDS = {
  command_execution: "command",
  file_change: "edit",
  file_search: "search",
  web_search: "search",
  subagent: "agent",
  dynamic_tool: "tool",
} as const satisfies Record<string, RunStep["kind"]>;
const STEP_ITEM_TYPES: ReadonlySet<string> = new Set(Object.keys(STEP_KINDS));

/** Fox reports its own preparation of the folder as a command of the turn. */
const isPreparation = (item: OrchestrationV2TurnItem) =>
  item.type === "command_execution" && item.input === WORKSPACE_PREPARATION_INPUT;

export const isStep = (item: OrchestrationV2TurnItem) =>
  STEP_ITEM_TYPES.has(item.type) && !isPreparation(item);

const firstLine = (text: string) => {
  const line = text.trim().split("\n", 1)[0]!.trim();
  return line.length > 200 ? `${line.slice(0, 199)}…` : line;
};

export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const add = Effect.fn("RunStepStore.add")(function* (rows: ReadonlyArray<SnapshotRecord>) {
    yield* Effect.forEach(
      rows,
      (row) => sql`
        INSERT INTO run_step_snapshots ${sql.insert({
          thread_id: row.threadId,
          run_id: row.runId,
          item_id: row.itemId,
          seq: row.seq,
          cwd: row.cwd,
          state: row.state,
          reason: row.reason,
          ref: row.ref,
          shared_with: row.sharedWith,
          changed_files: row.changedFiles,
          additions: row.additions,
          deletions: row.deletions,
          new_bytes: row.newBytes,
          captured_at: row.capturedAt,
        })}
        ON CONFLICT DO NOTHING
      `,
      { discard: true },
    );
  });

  const select = sql`
    SELECT thread_id AS "threadId", run_id AS "runId", item_id AS "itemId", seq, cwd, state,
      reason, ref, shared_with AS "sharedWith", changed_files AS "changedFiles", additions,
      deletions, new_bytes AS "newBytes", captured_at AS "capturedAt"
    FROM run_step_snapshots
  `;
  const ofRun = (threadId: ThreadId, runId: RunId) =>
    sql<SnapshotRecord>`${select} WHERE thread_id = ${threadId} AND run_id = ${runId} ORDER BY seq`;
  /** One row per snapshot, however many steps share it. */
  const savedOfThread = (threadId: ThreadId) =>
    sql<Pick<SnapshotRecord, "runId" | "seq" | "cwd" | "ref" | "newBytes" | "capturedAt">>`
      SELECT run_id AS "runId", MIN(seq) AS seq, cwd, ref, SUM(new_bytes) AS "newBytes",
        MIN(captured_at) AS "capturedAt"
      FROM run_step_snapshots
      WHERE thread_id = ${threadId} AND state = 'saved' AND ref IS NOT NULL
      GROUP BY run_id, ref
    `;

  /** Other chats whose snapshots have aged, so that finishing work also tidies up what lies idle. */
  const agedThreads = (before: number, limit: number) =>
    sql<{ readonly threadId: ThreadId }>`
      SELECT DISTINCT thread_id AS "threadId" FROM run_step_snapshots
      WHERE ref IS NOT NULL AND captured_at < ${before}
        AND thread_id IN (
          SELECT thread_id FROM run_step_snapshots
          WHERE state = 'saved' AND ref IS NOT NULL AND captured_at < ${before}
          GROUP BY thread_id, run_id HAVING COUNT(DISTINCT ref) > 3
        )
      LIMIT ${limit}
    `.pipe(Effect.map((rows) => rows.map((row) => row.threadId)));

  const markRemoved = Effect.fn("RunStepStore.markRemoved")(function* (
    threadId: ThreadId,
    refs: ReadonlyArray<string>,
  ) {
    for (let start = 0; start < refs.length; start += 500) {
      yield* sql`
        UPDATE run_step_snapshots SET state = 'removed', ref = NULL, new_bytes = 0
        WHERE thread_id = ${threadId} AND ${sql.in("ref", refs.slice(start, start + 500))}
      `;
    }
  });

  const run = (threadId: ThreadId, runId: RunId) =>
    sql<{ readonly status: string; readonly ordinal: number }>`
      SELECT status, ordinal FROM orchestration_v2_projection_runs
      WHERE thread_id = ${threadId} AND run_id = ${runId}
    `.pipe(Effect.map((rows) => rows[0]));

  const rolledBackRuns = (threadId: ThreadId) =>
    sql<{ readonly runId: string }>`
      SELECT run_id AS "runId" FROM orchestration_v2_projection_runs
      WHERE thread_id = ${threadId} AND status = 'rolled_back'
    `.pipe(Effect.map((rows) => new Set(rows.map((row) => row.runId))));

  /** Kept on this computer only, to judge later whether going through steps earns its place. */
  const countUse = (action: "opened" | "branched" | "raced" | "searched") =>
    sql`
      INSERT INTO run_step_use (action, day, uses) VALUES (${action}, date('now'), 1)
      ON CONFLICT DO UPDATE SET uses = uses + 1
    `.pipe(Effect.ignore({ log: "Warn" }));

  /** What was said in a run up to a step, oldest first. */
  const conversation = (threadId: ThreadId, runId: RunId, itemId: string) =>
    sql<{ readonly type: "user_message" | "assistant_message"; readonly text: string }>`
      SELECT type, substr(json_extract(payload_json, '$.text'), 1, 8000) AS text
      FROM orchestration_v2_projection_turn_items
      WHERE run_id = ${runId} AND thread_id = ${threadId}
        AND type IN ('user_message', 'assistant_message')
        AND ordinal <= (
          SELECT ordinal FROM orchestration_v2_projection_turn_items
          WHERE turn_item_id = ${itemId} AND thread_id = ${threadId}
        )
      ORDER BY ordinal, turn_item_id
      LIMIT 500
    `;

  const steps = Effect.fn("RunStepStore.steps")(function* (threadId: ThreadId, runId: RunId) {
    const rows = yield* sql<{
      readonly itemId: string;
      readonly type: keyof typeof STEP_KINDS;
      readonly status: string;
      readonly input: string | null;
      readonly description: string | null;
      readonly pattern: string | null;
      readonly fileName: string | null;
      readonly toolName: string | null;
      readonly title: string | null;
      readonly exitCode: number | null;
      readonly outputFailed: number | null;
      readonly outputTail: string | null;
      readonly completedAt: string | null;
      readonly total: number;
    }>`
      SELECT turn_item_id AS "itemId", type, status,
        substr(CASE WHEN type = 'command_execution' THEN json_extract(payload_json, '$.input') END, 1, 4000) AS input,
        substr(json_extract(payload_json, '$.description'), 1, 400) AS description,
        substr(coalesce(json_extract(payload_json, '$.pattern'), json_extract(payload_json, '$.patterns[0]')), 1, 400) AS pattern,
        json_extract(payload_json, '$.fileName') AS "fileName",
        json_extract(payload_json, '$.toolName') AS "toolName",
        substr(json_extract(payload_json, '$.title'), 1, 400) AS title,
        json_extract(payload_json, '$.exitCode') AS "exitCode",
        json_extract(payload_json, '$.outputIndicatesFailure') AS "outputFailed",
        CASE WHEN type = 'command_execution' AND json_extract(payload_json, '$.exitCode') IS NULL
          THEN substr(json_extract(payload_json, '$.output'), -4000) END AS "outputTail",
        json_extract(payload_json, '$.completedAt') AS "completedAt",
        COUNT(*) OVER () AS total
      FROM orchestration_v2_projection_turn_items
      WHERE run_id = ${runId} AND thread_id = ${threadId}
        AND ${sql.in("type", [...STEP_ITEM_TYPES])}
        AND NOT (type = 'command_execution' AND json_extract(payload_json, '$.input') = ${WORKSPACE_PREPARATION_INPUT})
      ORDER BY ordinal DESC, turn_item_id DESC
      LIMIT ${LISTED_STEPS}
    `;
    return {
      omitted: (rows[0]?.total ?? 0) - rows.length,
      rows: rows.toReversed().map((row): StepRow => ({
        itemId: TurnItemId.make(row.itemId),
        kind: STEP_KINDS[row.type],
        label: firstLine(
          row.input ??
            row.pattern ??
            row.fileName ??
            row.description ??
            row.title ??
            row.toolName ??
            "",
        ),
        running: row.status === "pending" || row.status === "running" || row.status === "waiting",
        failed:
          row.status === "failed" ||
          (row.type === "command_execution" &&
            commandIndicatesFailure({
              exitCode: row.exitCode ?? undefined,
              outputIndicatesFailure: row.outputFailed === 1,
              output: row.outputTail ?? undefined,
            })),
        exitCode: row.exitCode,
        endedAt: row.completedAt === null ? undefined : Date.parse(row.completedAt),
        permanent:
          row.status === "completed" && (row.exitCode ?? 0) === 0
            ? permanentEffect(row.input, row.toolName)
            : undefined,
      })),
    };
  });

  return {
    add,
    ofRun,
    savedOfThread,
    agedThreads,
    markRemoved,
    run,
    rolledBackRuns,
    steps,
    conversation,
    countUse,
  };
});
export type RunStepStore = Effect.Success<typeof make>;
