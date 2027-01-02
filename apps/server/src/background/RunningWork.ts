import {
  canStopNativeSubagent,
  OrchestrationV2SubagentJson,
} from "@t3tools/contracts/orchestrationV2";
import * as Schema from "effect/Schema";
import * as Option from "effect/Option";
import { NodeId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { RunningWork, RunningWorkEntry } from "@t3tools/contracts/desktopBootstrap";
import { readNativeTerminalId, type TerminalSummary } from "@t3tools/contracts/terminal";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import * as TerminalManager from "../terminal/Manager.ts";
import * as KeepAwake from "./KeepAwake.ts";
import { listMemoryWork } from "./memoryWork.ts";

const MAX_TITLES = 20;
export type { RunningWork };
const UNKNOWN = { kind: "unknown", title: "" } as const;
export const UNKNOWN_WORK: ReadonlyArray<RunningWork> = [UNKNOWN];

const chatWork = Effect.fn("RunningWork.chatWork")(function* (includeSubagents: boolean) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<{
    readonly threadId: string;
    readonly title: string;
    readonly since: string;
  }>`
    WITH active AS (
      SELECT thread_id, requested_at AS since FROM orchestration_v2_projection_runs
      WHERE status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
        AND NOT (status = 'queued' AND json_valid(payload_json)
          AND json_extract(payload_json, '$.queueHeld') IS 1)
      UNION ALL
      SELECT thread_id, COALESCE(started_at, updated_at) FROM orchestration_v2_projection_subagents
      WHERE ${includeSubagents ? 1 : 0} = 1 AND origin = 'provider_native' AND status = 'running'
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

export const workingThreadIds = chatWork(true).pipe(
  Effect.map((chats) => chats.map(({ threadId }) => threadId)),
);

/** Turns that run, and background work that agents wait for. A person's answer can take days. */
const turnWork = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<{ readonly title: string; readonly since: string }>`
    WITH active AS (
      SELECT run.thread_id, COALESCE(
        CASE WHEN json_valid(run.payload_json) THEN json_extract(run.payload_json, '$.startedAt') END,
        run.requested_at
      ) AS since
      FROM orchestration_v2_projection_runs AS run
      WHERE run.status IN ('preparing', 'starting', 'running')
        AND (
          NOT EXISTS (
            SELECT 1 FROM orchestration_v2_projection_runtime_requests AS request
            WHERE request.thread_id = run.thread_id AND request.status = 'pending'
          )
          OR EXISTS (
            SELECT 1 FROM orchestration_v2_projection_turn_items AS item
            WHERE item.run_id = run.run_id AND item.type = 'command_execution'
              AND item.status = 'running'
          )
        )
      UNION ALL
      SELECT thread_id, COALESCE(started_at, updated_at) FROM orchestration_v2_projection_subagents
      WHERE origin = 'provider_native' AND status = 'running'
      UNION ALL
      SELECT provider_thread.thread_id, provider_thread.updated_at
      FROM orchestration_v2_projection_provider_threads AS provider_thread
      WHERE EXISTS (
        SELECT 1 FROM json_each(
          CASE WHEN json_valid(provider_thread.payload_json)
          THEN provider_thread.payload_json ELSE '{}' END,
          '$.pendingBackgroundTasks'
        ) AS task
        WHERE json_extract(task.value, '$.needsUserAction') IS NOT 1
          AND (json_extract(task.value, '$.awaited') = 1
            OR json_extract(task.value, '$.kind') IN ('subagent', 'background_task'))
      )
    )
    SELECT threads.title, MIN(active.since) AS since
    FROM active JOIN orchestration_v2_projection_threads AS threads USING (thread_id)
    WHERE threads.deleted_at IS NULL
    GROUP BY threads.thread_id
    ORDER BY since, threads.thread_id
    LIMIT ${MAX_TITLES}
  `.pipe(NodeSqliteClient.readOnly);
});

/**
 * What an update still waits for after its day: turns, and agents that say they work. A terminal,
 * a dev server or a watcher left open would hold it back for ever.
 */
export const listTurns = Effect.gen(function* () {
  const terminals = yield* TerminalManager.TerminalManager;
  const agents = (yield* terminals.listMetadata).filter(
    ({ status, programStatus }) => status === "running" && programStatus?.state === "working",
  );
  return [
    ...(yield* turnWork).map(({ title, since }) => ({ kind: "chat" as const, title, since })),
    ...agents.map(({ label }) => ({ kind: "agent" as const, title: label })),
    ...(yield* listMemoryWork),
  ] satisfies ReadonlyArray<RunningWork>;
}).pipe(Effect.orElseSucceed(() => UNKNOWN_WORK));

const decodeSubagent = Schema.decodeUnknownOption(
  Schema.fromJsonString(OrchestrationV2SubagentJson),
);

const subagentWork = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{
    readonly threadId: string;
    readonly subagentId: string;
    readonly since: string;
    readonly payloadJson: string;
  }>`
    SELECT agent.thread_id AS "threadId", agent.subagent_id AS "subagentId",
      COALESCE(agent.started_at, agent.updated_at) AS since, agent.payload_json AS "payloadJson"
    FROM orchestration_v2_projection_subagents AS agent
    JOIN orchestration_v2_projection_threads AS threads USING (thread_id)
    WHERE agent.origin = 'provider_native' AND agent.status = 'running' AND threads.deleted_at IS NULL
    ORDER BY agent.updated_at DESC, agent.subagent_id
  `.pipe(NodeSqliteClient.readOnly);
  return rows.map(({ threadId, subagentId, since, payloadJson }) => {
    const agent = Option.getOrNull(decodeSubagent(payloadJson));
    return {
      kind: "subagent" as const,
      title: agent?.title ?? "",
      threadId: ThreadId.make(threadId),
      subagentId: NodeId.make(subagentId),
      since,
      canStop: agent !== null && canStopNativeSubagent(agent),
    };
  });
});

const runningChats = Effect.fn("RunningWork.runningChats")(
  function* (detailed: boolean) {
    const rows = yield* chatWork(!detailed);
    const agents = detailed ? yield* subagentWork : [];
    if (rows.length === 0 && agents.length === 0) {
      const [working, command] = yield* Effect.all([
        KeepAwake.hasProviderWork,
        KeepAwake.hasRunningAgentCommand,
      ]);
      return working || command ? [UNKNOWN] : [];
    }
    return [
      ...rows.map(({ title, threadId, since }) => ({
        kind: "chat" as const,
        title,
        threadId: ThreadId.make(threadId),
        since,
      })),
      ...agents,
    ];
  },
  Effect.orElseSucceed(() => [UNKNOWN]),
);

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
const readWork = Effect.fn("RunningWork.readWork")(function* (
  includeIdle: boolean,
  detailed: boolean,
) {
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
  return [...(yield* runningChats(detailed)), ...live.map(terminalWork)];
});

export const listEntries = (includeSubagents = false) => readWork(true, includeSubagents);

export const list = Effect.all([readWork(false, false), listMemoryWork]).pipe(
  Effect.map(([work, inMemory]): ReadonlyArray<RunningWork> => {
    let chatCount = 0;
    return [
      ...work
        .filter(({ kind }) => kind !== "chat" || ++chatCount <= MAX_TITLES)
        .map(({ kind, title }) => ({
          kind: kind === "subagent" ? ("agent" as const) : kind,
          title,
        })),
      ...inMemory.map(({ since: _since, ...work }) => work),
    ];
  }),
);
