import { expect, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { ScheduledTaskUpsertInput } from "@t3tools/contracts/scheduledTask";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import { afterEach, beforeEach, vi } from "vite-plus/test";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import {
  makeScheduledTaskServiceLayer,
  makeStubLaunchResult,
} from "../../testkit/ScheduledTaskHarness.ts";
import * as ScheduledTaskService from "./ScheduledTaskService.ts";

beforeEach(() => vi.stubEnv("TZ", "America/Los_Angeles"));
afterEach(() => vi.unstubAllEnvs());

const decodeInput = Schema.decodeUnknownEffect(ScheduledTaskUpsertInput);

const at = (month: number, day: number, hour: number, minute = 0) =>
  DateTime.toEpochMillis(
    DateTime.makeZonedUnsafe(
      { year: 2026, month, day, hour, minute, second: 0, millisecond: 0 },
      { timeZone: DateTime.zoneMakeLocal(), adjustForTimeZone: true },
    ),
  );
const isoAt = (...time: Parameters<typeof at>) =>
  DateTime.formatIso(DateTime.makeUnsafe(at(...time)));

const daily = {
  title: "Morning report",
  prompt: "Write the morning report.",
  enabled: true,
  schedule: { type: "fixed_time", timeOfDay: "09:00" },
  projectId: "project-asleep",
  workspaceStrategy: { type: "root" },
  modelSelection: { instanceId: "codex", model: "gpt-5.4" },
  runtimeMode: "full-access",
  interactionMode: "default",
};

const makeFixture = (exitCode = 0) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const launches = yield* Ref.make<ReadonlyArray<string>>([]);
    const asleep = yield* Ref.make(false);
    // The test clock would run every poll on the way, which a sleeping computer does not.
    const sleepUntil = (time: number) =>
      Ref.set(asleep, true).pipe(
        Effect.andThen(TestClock.setTime(time)),
        Effect.andThen(Ref.set(asleep, false)),
      );
    const awake = <A, E>(effect: Effect.Effect<A, E, ScheduledTaskService.ScheduledTaskService>) =>
      effect.pipe(
        Effect.provide(
          Layer.fresh(
            makeScheduledTaskServiceLayer({
              sql,
              scheduler: {
                register: (name, work) =>
                  name !== "scheduled-tasks"
                    ? Effect.void
                    : Effect.sleep("5 seconds").pipe(
                        Effect.andThen(Ref.get(asleep)),
                        Effect.flatMap((sleeping) => (sleeping ? Effect.void : work)),
                        Effect.ignore,
                        Effect.forever,
                        Effect.forkScoped,
                        Effect.asVoid,
                      ),
              },
              processRunner: {
                run: () =>
                  Effect.succeed({
                    stdout: "",
                    stderr: "sh: 1: no-such-check: not found",
                    code: ChildProcessSpawner.ExitCode(exitCode),
                    timedOut: false,
                    stdoutTruncated: false,
                    stderrTruncated: false,
                    stdoutInvalidUtf8: false,
                    stderrInvalidUtf8: false,
                  }),
              },
              decorateLaunch: (real) => ({
                ...real,
                isNonGitProject: () => Effect.succeed(false),
                launch: (input) =>
                  Effect.gen(function* () {
                    const now = yield* DateTime.now;
                    yield* Ref.update(launches, (times) => [...times, DateTime.formatIso(now)]);
                    return makeStubLaunchResult(ThreadId.make("thread-asleep"), input);
                  }),
              }),
            }),
          ),
        ),
      );
    return { sql, launches: Ref.get(launches), awake, sleepUntil };
  });

const run = <A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
  effect.pipe(Effect.provide(SqlitePersistence.layerMemory));

const create = (fields: Record<string, unknown> = {}) =>
  Effect.gen(function* () {
    const service = yield* ScheduledTaskService.ScheduledTaskService;
    return (yield* service.upsert(yield* decodeInput({ ...daily, ...fields }))).task;
  });

const readTask = Effect.gen(function* () {
  const service = yield* ScheduledTaskService.ScheduledTaskService;
  const [task] = (yield* service.list()).tasks;
  return { task: task!, history: (yield* service.history({ id: task!.id })).entries };
});

it.effect("a time slept through runs once, about a minute after waking", () =>
  run(
    Effect.gen(function* () {
      yield* TestClock.setTime(at(7, 1, 8));
      const { awake, launches, sleepUntil } = yield* makeFixture();
      yield* awake(
        Effect.gen(function* () {
          expect((yield* create()).whenAsleep).toBe("run_once");
          yield* TestClock.adjust("30 seconds");
          yield* sleepUntil(at(7, 1, 9, 15));
          yield* TestClock.adjust("40 seconds");
          expect(yield* launches).toEqual([]);
          yield* TestClock.adjust("40 seconds");
          expect(yield* launches).toHaveLength(1);
          yield* TestClock.adjust("1 hour");
          expect(yield* launches).toHaveLength(1);
          const { task, history } = yield* readTask;
          expect(task.nextRunAt).toBe(isoAt(7, 2, 9));
          expect(history.map(({ kind, count }) => [kind, count])).toEqual([
            ["started", 1],
            ["ran_late", 1],
          ]);
        }),
      );
    }),
  ),
);

it.effect("three days asleep become one run and one history line", () =>
  run(
    Effect.gen(function* () {
      yield* TestClock.setTime(at(7, 1, 8));
      const { awake, launches, sleepUntil } = yield* makeFixture();
      yield* awake(
        Effect.gen(function* () {
          yield* create();
          yield* TestClock.adjust("30 seconds");
          yield* sleepUntil(at(7, 3, 20));
          yield* TestClock.adjust("2 minutes");
          expect(yield* launches).toHaveLength(1);
          const { task, history } = yield* readTask;
          expect(task.nextRunAt).toBe(isoAt(7, 4, 9));
          expect(history[1]).toMatchObject({
            kind: "ran_late",
            count: 3,
            at: isoAt(7, 1, 9),
            lastAt: isoAt(7, 3, 9),
          });
        }),
      );
    }),
  ),
);

it.effect("a sleep over a daylight saving change runs once and keeps the local time", () =>
  run(
    Effect.gen(function* () {
      yield* TestClock.setTime(at(10, 31, 20));
      const { awake, launches, sleepUntil } = yield* makeFixture();
      yield* awake(
        Effect.gen(function* () {
          yield* create({ schedule: { type: "fixed_time", timeOfDay: "01:30" } });
          yield* TestClock.adjust("30 seconds");
          yield* sleepUntil(at(11, 1, 9));
          yield* TestClock.adjust("2 minutes");
          expect(yield* launches).toHaveLength(1);
          const { task, history } = yield* readTask;
          expect(task.nextRunAt).toBe(isoAt(11, 2, 1, 30));
          expect(history[1]).toMatchObject({ kind: "ran_late", count: 1 });
        }),
      );
    }),
  ),
);

it.effect("a restart during the wait still gives one run", () =>
  run(
    Effect.gen(function* () {
      yield* TestClock.setTime(at(7, 1, 8));
      const { awake, launches } = yield* makeFixture();
      yield* awake(create());
      yield* TestClock.setTime(at(7, 1, 9, 15));
      yield* awake(TestClock.adjust("30 seconds"));
      expect(yield* launches).toEqual([]);
      yield* awake(
        Effect.gen(function* () {
          yield* TestClock.adjust("50 seconds");
          expect(yield* launches).toEqual([]);
          yield* TestClock.adjust("30 seconds");
          expect(yield* launches).toHaveLength(1);
        }),
      );
      yield* awake(TestClock.adjust("5 minutes"));
      expect(yield* launches).toHaveLength(1);
    }),
  ),
);

it.effect("a late run cut off by a restart before it was sent is sent once after it", () =>
  run(
    Effect.gen(function* () {
      yield* TestClock.setTime(at(7, 1, 8));
      const { sql, awake, launches } = yield* makeFixture();
      yield* awake(create());
      yield* sql`UPDATE scheduled_tasks SET last_run_status = 'running',
        last_run_at = ${isoAt(7, 1, 9, 30)}, updated_at = ${isoAt(7, 1, 9, 30)}`;
      yield* TestClock.setTime(at(7, 1, 9, 31));
      yield* awake(TestClock.adjust("5 minutes"));
      expect(yield* launches).toHaveLength(1);
    }),
  ),
);

it.effect("Skip runs nothing, keeps the last result and leaves one quiet line", () =>
  run(
    Effect.gen(function* () {
      yield* TestClock.setTime(at(7, 1, 8));
      const { awake, launches, sleepUntil } = yield* makeFixture();
      yield* awake(
        Effect.gen(function* () {
          yield* create({ whenAsleep: "skip" });
          yield* TestClock.adjust("30 seconds");
          yield* sleepUntil(at(7, 3, 20));
          yield* TestClock.adjust("5 minutes");
          expect(yield* launches).toEqual([]);
          const { task, history } = yield* readTask;
          expect(task).toMatchObject({
            whenAsleep: "skip",
            lastRunStatus: "never",
            lastRunError: null,
            nextRunAt: isoAt(7, 4, 9),
          });
          expect(history).toMatchObject([{ kind: "missed", count: 3 }]);
        }),
      );
    }),
  ),
);

it.effect("a task saved before the choice existed keeps its rule through an edit", () =>
  run(
    Effect.gen(function* () {
      yield* TestClock.setTime(at(7, 1, 8));
      const { sql, awake, launches, sleepUntil } = yield* makeFixture();
      yield* awake(
        Effect.gen(function* () {
          const { id } = yield* create();
          yield* sql`UPDATE scheduled_tasks SET when_asleep = NULL`;
          expect((yield* create({ id, title: "Renamed" })).whenAsleep).toBeUndefined();
          yield* TestClock.adjust("30 seconds");
          yield* sleepUntil(at(7, 1, 9, 30));
          yield* TestClock.adjust("5 minutes");
          expect(yield* launches).toEqual([]);
          expect((yield* readTask).task.lastRunStatus).toBe("failed");
          expect((yield* create({ id, whenAsleep: "run_once" })).whenAsleep).toBe("run_once");
        }),
      );
    }),
  ),
);

it.effect("a late run on a wrong clock keeps that time used after the clock is corrected", () =>
  run(
    Effect.gen(function* () {
      yield* TestClock.setTime(at(6, 30, 20));
      const { awake, launches, sleepUntil } = yield* makeFixture();
      yield* awake(
        Effect.gen(function* () {
          yield* create();
          yield* TestClock.adjust("30 seconds");
          // It is 08:00, but the clock reads 11:00 until the network corrects it.
          yield* sleepUntil(at(7, 1, 11));
          yield* TestClock.adjust("2 minutes");
          expect(yield* launches).toHaveLength(1);
        }),
      );
      // A new server, as the test clock would not poll on a clock that was put back.
      yield* TestClock.setTime(at(7, 1, 8, 3));
      yield* awake(
        Effect.gen(function* () {
          yield* TestClock.adjust("2 hours");
          expect(yield* launches).toHaveLength(1);
          expect((yield* readTask).task.nextRunAt).toBe(isoAt(7, 2, 9));
        }),
      );
    }),
  ),
);

it.effect("a time missed by less than a minute also waits for the network", () =>
  run(
    Effect.gen(function* () {
      yield* TestClock.setTime(at(7, 1, 7));
      const { awake, launches, sleepUntil } = yield* makeFixture();
      yield* awake(
        Effect.gen(function* () {
          yield* create();
          yield* TestClock.adjust("30 seconds");
          yield* sleepUntil(at(7, 1, 9) + 40_000);
          yield* TestClock.adjust("30 seconds");
          expect(yield* launches).toEqual([]);
          yield* TestClock.adjust("45 seconds");
          expect(yield* launches).toHaveLength(1);
        }),
      );
    }),
  ),
);

it.effect("Skip leaves out a time slept through by a few minutes, and keeps one that was not", () =>
  run(
    Effect.gen(function* () {
      yield* TestClock.setTime(at(7, 1, 8));
      const { awake, launches, sleepUntil } = yield* makeFixture();
      yield* awake(
        Effect.gen(function* () {
          yield* create({ whenAsleep: "skip" });
          yield* TestClock.adjust("30 seconds");
          yield* sleepUntil(at(7, 1, 9, 8));
          yield* TestClock.adjust("5 minutes");
          expect(yield* launches).toEqual([]);
          yield* sleepUntil(at(7, 3, 9, 3));
          yield* TestClock.adjust("5 minutes");
          expect(yield* launches).toEqual([]);
          expect((yield* readTask).history).toMatchObject([
            { kind: "missed", count: 2 },
            { kind: "missed", count: 1 },
          ]);
          yield* sleepUntil(at(7, 4, 8, 59));
          yield* TestClock.adjust("2 minutes");
          expect(yield* launches).toHaveLength(1);
        }),
      );
    }),
  ),
);

it.effect("the history tells a skipped time from a later one that ran on time", () =>
  run(
    Effect.gen(function* () {
      yield* TestClock.setTime(at(7, 1, 8));
      const { awake, launches } = yield* makeFixture();
      yield* awake(create({ whenAsleep: "skip" }));
      // Fox was closed, so nothing tells that the computer slept.
      yield* TestClock.setTime(at(7, 2, 9, 3));
      yield* awake(
        Effect.gen(function* () {
          yield* TestClock.adjust("30 seconds");
          expect(yield* launches).toHaveLength(1);
          expect((yield* readTask).history).toMatchObject([
            { kind: "started" },
            { kind: "missed", count: 1, at: isoAt(7, 1, 9), lastAt: isoAt(7, 1, 9) },
          ]);
        }),
      );
    }),
  ),
);

it.effect("a late run that was sent before a restart leaves the next time in place", () =>
  run(
    Effect.gen(function* () {
      yield* TestClock.setTime(at(6, 30, 8));
      const { sql, awake, launches } = yield* makeFixture();
      const { id } = yield* awake(create());
      const startedMs = at(7, 1, 8, 59) + 30_000;
      const started = DateTime.formatIso(DateTime.makeUnsafe(startedMs));
      yield* sql`UPDATE scheduled_tasks SET last_run_status = 'running',
        last_run_at = ${started}, updated_at = ${started}`;
      yield* sql`
        INSERT INTO orchestration_command_receipts
          (command_id, aggregate_kind, aggregate_id, command_type, accepted_at, result_sequence, status, error)
        VALUES (${`scheduled-task:${id}:${startedMs}:scheduled`}, 'thread', 'thread-sent',
          'thread.create', ${started}, 1, 'accepted', NULL)
      `;
      yield* TestClock.setTime(at(7, 1, 9, 3));
      yield* awake(
        Effect.gen(function* () {
          yield* TestClock.adjust("2 minutes");
          expect(yield* launches).toHaveLength(1);
          expect((yield* readTask).task.nextRunAt).toBe(isoAt(7, 2, 9));
        }),
      );
    }),
  ),
);

it.effect.each([126, 127])("a check that ends with %s is an error, not nothing to do", (code) =>
  run(
    Effect.gen(function* () {
      yield* TestClock.setTime(at(7, 1, 8, 59));
      const { awake, launches } = yield* makeFixture(code);
      yield* awake(
        Effect.gen(function* () {
          yield* create({
            gateScript: "no-such-check",
            workspaceStrategy: { type: "existing_worktree", worktreePath: "/repo" },
          });
          yield* TestClock.adjust("90 seconds");
          expect(yield* launches).toEqual([]);
          const { task, history } = yield* readTask;
          expect(task.lastRunStatus).toBe("failed");
          expect(task.lastRunError).toContain("sh: 1: no-such-check: not found");
          expect(history).toMatchObject([{ kind: "check_failed", count: 1 }]);
        }),
      );
    }),
  ),
);

it.effect("nothing to do is one line however often it repeats", () =>
  run(
    Effect.gen(function* () {
      yield* TestClock.setTime(at(7, 1, 8));
      const { awake, launches } = yield* makeFixture(1);
      yield* awake(
        Effect.gen(function* () {
          yield* create({
            gateScript: "test -f ready",
            workspaceStrategy: { type: "existing_worktree", worktreePath: "/repo" },
            schedule: { type: "interval", everyMs: 60_000 },
          });
          yield* TestClock.adjust("5 minutes");
          yield* TestClock.adjust("10 seconds");
          expect(yield* launches).toEqual([]);
          const { task, history } = yield* readTask;
          expect(task.lastRunStatus).toBe("never");
          expect(history).toMatchObject([{ kind: "nothing_to_do", count: 5 }]);
        }),
      );
    }),
  ),
);
