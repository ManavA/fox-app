import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { RunningWork, RunningWorkEntry } from "@t3tools/contracts/desktopBootstrap";
import { readNativeTerminalId, type TerminalSummary } from "@t3tools/contracts/terminal";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import * as TerminalManager from "../terminal/Manager.ts";
import * as KeepAwake from "./KeepAwake.ts";

const MAX_TITLES = 20;
export type { RunningWork };
const UNKNOWN = { kind: "unknown", title: "" } as const;
export const UNKNOWN_WORK: ReadonlyArray<RunningWork> = [UNKNOWN];

const chatWork = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<{ readonly threadId: string; readonly title: string; readonly since: string }>`
    WITH active AS (
      SELECT thread_id, requested_at AS since FROM orchestration_v2_projection_runs
      WHERE status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
        AND NOT (status = 'queued' AND json_valid(payload_json)
          AND json_extract(payload_json, '$.queueHeld') IS 1)
      UNION ALL
      SELECT thread_id, COALESCE(started_at, updated_at) FROM orchestration_v2_projection_subagents
      WHERE origin = 'provider_native' AND status = 'running'
      UNION ALL
      SELECT thread_id, updated_at FROM orchestration_v2_projection_provider_threads
      WHERE CASE WHEN json_valid(payload_json)
        THEN json_array_length(payload_json, '$.pendingBackgroundTasks') > 0 ELSE 0 END
    )
    SELECT threads.thread_id AS "threadId", threads.title, MIN(active.since) AS since
    FROM active JOIN orchestration_v2_projection_threads AS threads USING (thread_id)
    WHERE threads.deleted_at IS NULL
    GROUP BY threads.thread_id
    ORDER BY threads.updated_at DESC, threads.thread_id
  `.pipe(NodeSqliteClient.readOnly);
});

const runningChats = Effect.gen(function* () {
  const rows = yield* chatWork;
  if (rows.length === 0) {
    const [working, command] = yield* Effect.all([
      KeepAwake.hasProviderWork,
      KeepAwake.hasRunningAgentCommand,
    ]);
    return working || command ? [UNKNOWN] : [];
  }
  return rows.map(({ title, threadId, since }) => ({
    kind: "chat" as const,
    title,
    threadId: ThreadId.make(threadId),
    since,
  }));
}).pipe(Effect.orElseSucceed(() => [UNKNOWN]));

const terminalWork = (terminal: TerminalSummary): RunningWorkEntry => ({
  kind: readNativeTerminalId(terminal.terminalId) === null ? "terminal" : "agent",
  title: terminal.label,
  threadId: ThreadId.make(terminal.threadId),
  terminalId: terminal.terminalId,
  lastActivity: terminal.updatedAt,
  ...(terminal.commandStartedAt === undefined
    ? {}
    : { commandStartedAt: terminal.commandStartedAt }),
});

/** Everything a restart would stop. What cannot be read counts as work. */
const readWork = Effect.fn("RunningWork.readWork")(function* (includeIdle: boolean) {
  const terminals = yield* TerminalManager.TerminalManager;
  const idle = new Set(
    includeIdle
      ? []
      : (yield* terminals.idleShells).map(
          ({ threadId, terminalId }) => `${threadId}\0${terminalId}`,
        ),
  );
  // Any other live terminal counts: what it runs can be newer than the last look at it.
  const live = (yield* terminals.listMetadata).filter(
    ({ status, threadId, terminalId }) =>
      (status === "starting" || status === "running") && !idle.has(`${threadId}\0${terminalId}`),
  );
  return [...(yield* runningChats), ...live.map(terminalWork)];
});

export const listEntries = readWork(true);

export const list = readWork(false).pipe(
  Effect.map((work): ReadonlyArray<RunningWork> => {
    let chatCount = 0;
    return work
      .filter(({ kind }) => kind !== "chat" || ++chatCount <= MAX_TITLES)
      .map(({ kind, title }) => ({ kind, title }));
  }),
);
