import type { RunningWork } from "@t3tools/contracts/desktopBootstrap";
import { readNativeTerminalId, type TerminalSummary } from "@t3tools/contracts/terminal";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import * as TerminalManager from "../terminal/Manager.ts";
import * as KeepAwake from "./KeepAwake.ts";

// Clients show a few names, not a list.
const MAX_TITLES = 20;
export type { RunningWork };
const UNKNOWN: RunningWork = { kind: "unknown", title: "" };
export const UNKNOWN_WORK: ReadonlyArray<RunningWork> = [UNKNOWN];

const chatTitles = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<{ readonly title: string }>`
    SELECT title FROM orchestration_v2_projection_threads
    WHERE deleted_at IS NULL AND (
      thread_id IN (
        SELECT thread_id FROM orchestration_v2_projection_runs
        WHERE status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
          AND NOT (status = 'queued' AND json_valid(payload_json)
            AND json_extract(payload_json, '$.queueHeld') IS 1)
      )
      OR thread_id IN (
        SELECT thread_id FROM orchestration_v2_projection_subagents
        WHERE origin = 'provider_native' AND status = 'running'
      )
      OR thread_id IN (
        SELECT thread_id FROM orchestration_v2_projection_provider_threads
        WHERE CASE WHEN json_valid(payload_json)
          THEN json_array_length(payload_json, '$.pendingBackgroundTasks') > 0 ELSE 0 END
      )
    )
    ORDER BY updated_at DESC
    LIMIT ${MAX_TITLES}
  `.pipe(NodeSqliteClient.readOnly);
});

const runningChats = Effect.all([KeepAwake.hasProviderWork, KeepAwake.hasRunningAgentCommand]).pipe(
  Effect.flatMap(([working, command]) => (working || command ? chatTitles : Effect.undefined)),
  Effect.map((rows): ReadonlyArray<RunningWork> => {
    if (rows === undefined) return [];
    if (rows.length === 0) return [UNKNOWN];
    return rows.map(({ title }) => ({ kind: "chat", title }));
  }),
  Effect.orElseSucceed((): ReadonlyArray<RunningWork> => [UNKNOWN]),
);

const terminalWork = (terminal: TerminalSummary): RunningWork => ({
  kind: readNativeTerminalId(terminal.terminalId) === null ? "terminal" : "agent",
  title: terminal.label,
});

/** Everything a restart would stop. What cannot be read counts as work. */
export const list = Effect.gen(function* () {
  const terminals = yield* TerminalManager.TerminalManager;
  const idle = new Set(
    (yield* terminals.idleShells).map(({ threadId, terminalId }) => `${threadId}\0${terminalId}`),
  );
  // Any other live terminal counts: what it runs can be newer than the last look at it.
  const live = (yield* terminals.listMetadata).filter(
    ({ status, threadId, terminalId }) =>
      (status === "starting" || status === "running") && !idle.has(`${threadId}\0${terminalId}`),
  );
  return [...(yield* runningChats), ...live.map(terminalWork)];
}).pipe(Effect.withSpan("RunningWork.list"));
