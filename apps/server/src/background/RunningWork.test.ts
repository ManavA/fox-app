import { expect, it } from "@effect/vitest";
import type { TerminalSummary } from "@t3tools/contracts/terminal";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import { HOLDS_AT_MOST_MS, holdsUpdate } from "./memoryWork.ts";
import * as RunningWork from "./RunningWork.ts";

const at = "2026-12-30T10:00:00.000Z";
const terminal = (terminalId: string, patch: Partial<TerminalSummary>): TerminalSummary => ({
  threadId: "terminal-thread",
  terminalId,
  cwd: "/project",
  worktreePath: null,
  status: "running",
  pid: 1,
  exitCode: null,
  exitSignal: null,
  hasRunningSubprocess: true,
  label: terminalId,
  updatedAt: at,
  ...patch,
});
let terminals: ReadonlyArray<TerminalSummary> = [];
const layer = Layer.merge(
  SqlitePersistence.layerMemory,
  // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- Which terminals are open is the input; opening real ones has its own tests.
  Layer.mock(TerminalManager.TerminalManager, {
    idleShells: Effect.succeed([]),
    listMetadata: Effect.sync(() => terminals),
  }),
);

const chat = Effect.fn(function* (id: string, status: string, payload: object = {}) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO orchestration_v2_projection_threads (
    thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
    created_at, updated_at, payload_json
  ) VALUES (${id}, 'project', ${id}, 'codex', 'full-access', 'default', ${at}, ${at}, '{}')`;
  yield* sql`INSERT INTO orchestration_v2_projection_runs (
    run_id, thread_id, ordinal, provider, status, requested_at, payload_json
  ) VALUES (${`run-${id}`}, ${id}, 1, 'codex', ${status}, ${at}, ${JSON.stringify(payload)})`;
});
const background = Effect.fn(function* (id: string, task: object) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO orchestration_v2_projection_provider_threads (
    provider_thread_id, thread_id, provider, status, updated_at, payload_json
  ) VALUES (${id}, ${id}, 'claudeAgent', 'idle', ${at},
    ${JSON.stringify({ pendingBackgroundTasks: [task] })})`;
});
const askPerson = Effect.fn(function* (id: string) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO orchestration_v2_projection_runtime_requests (
    runtime_request_id, thread_id, node_id, kind, status, created_at, payload_json
  ) VALUES (${`request-${id}`}, ${id}, 'node', 'user_input', 'pending', ${at}, '{}')`;
});
const command = Effect.fn(function* (id: string) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO orchestration_v2_projection_turn_items (
    turn_item_id, thread_id, run_id, ordinal, type, status, updated_at, payload_json
  ) VALUES (${`item-${id}`}, ${id}, ${`run-${id}`}, 1, 'command_execution', 'running', ${at}, '{}')`;
});

it.effect.each([
  ["an idle terminal", () => Effect.sync(() => void (terminals = [terminal("shell", {})]))],
  [
    "a dev server in a terminal",
    () => Effect.sync(() => void (terminals = [terminal("pnpm dev", { commandStartedAt: 1 })])),
  ],
  [
    "a dev server or watcher that an agent left running",
    () =>
      chat("done", "completed").pipe(
        Effect.andThen(background("done", { kind: "command", taskId: "1", command: "vp dev" })),
      ),
  ],
  [
    "a chat that waits for the person",
    () => chat("asks", "running").pipe(Effect.andThen(askPerson("asks"))),
  ],
  [
    "background work that waits for the person",
    () =>
      chat("signs-in", "waiting").pipe(
        Effect.andThen(
          background("signs-in", {
            kind: "command",
            taskId: "1",
            awaited: true,
            needsUserAction: true,
          }),
        ),
      ),
  ],
  ["a held queue", () => chat("held", "queued", { queueHeld: true })],
  ["a turn that waits in the queue", () => chat("queued", "queued")],
] as const)("after the day, an update does not wait for %s", ([, arrange]) =>
  Effect.gen(function* () {
    terminals = [];
    yield* arrange();
    expect(yield* RunningWork.listTurns).toEqual([]);
  }).pipe(Effect.provide(layer)),
);

it.effect("after the day, an update waits for turns and what agents wait for, oldest first", () =>
  Effect.gen(function* () {
    terminals = [
      terminal("Codex", {
        programStatus: { state: "working", kind: null, progress: null, message: null },
      }),
      terminal("Claude", {
        programStatus: { state: "blocked", kind: "question", progress: null, message: null },
      }),
    ];
    yield* chat("Fix login", "running", { startedAt: "2026-12-30T09:20:00.000Z" });
    yield* chat("Tests", "running");
    yield* askPerson("Tests");
    yield* command("Tests");
    yield* chat("Wait for the build", "waiting");
    yield* background("Wait for the build", { kind: "command", taskId: "1", awaited: true });
    expect(yield* RunningWork.listTurns).toEqual([
      { kind: "chat", title: "Fix login", since: "2026-12-30T09:20:00.000Z" },
      { kind: "chat", title: "Tests", since: at },
      { kind: "chat", title: "Wait for the build", since: at },
      { kind: "agent", title: "Codex" },
    ]);
  }).pipe(Effect.provide(layer)),
);

it.effect("work that is only in memory holds back a restart and an update, for a day at most", () =>
  Effect.gen(function* () {
    terminals = [];
    const named = { kind: "agent", title: "Installation of Codex", holder: "agent-install" };
    const both = Effect.all([RunningWork.list, RunningWork.listTurns]);
    const hung = yield* Effect.never.pipe(
      holdsUpdate("agent-install", "Codex"),
      // The same install as a part of another one is named once.
      holdsUpdate("agent-install", "Codex"),
      Effect.forkChild({ startImmediately: true }),
    );
    expect(yield* both).toEqual([
      [{ ...named, subject: "Codex" }],
      [{ ...named, subject: "Codex", since: "1970-01-01T00:00:00.000Z" }],
    ]);
    yield* TestClock.adjust(HOLDS_AT_MOST_MS - 1);
    expect(yield* both).toMatchObject([[named], [named]]);
    yield* TestClock.adjust(1);
    expect(yield* both).toEqual([[], []]);

    yield* Fiber.interrupt(hung);
    const next = yield* Effect.never.pipe(
      holdsUpdate("chat-import"),
      Effect.forkChild({ startImmediately: true }),
    );
    expect(yield* RunningWork.list).toMatchObject([{ title: "Import of chats" }]);
    yield* Fiber.interrupt(next);
    expect(yield* both).toEqual([[], []]);
  }).pipe(Effect.provide(layer)),
);
