import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { FoxFindInput } from "@t3tools/contracts/fox";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import {
  exited,
  layerFoxWorkspace,
  projectId,
  statusJson,
} from "../project/FoxWorkspace.testkit.ts";
import * as FoxFind from "./FoxFind.ts";

const root = process.cwd();
const threadId = ThreadId.make("thread");

const findWith = (
  answer: string,
  input: Omit<FoxFindInput, "projectId">,
  commands: ReadonlyArray<{ readonly output: string; readonly exitCode: number }> = [],
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    for (const [at, { output, exitCode }] of commands.entries()) {
      const payload = JSON.stringify({ input: "vp test run", output, exitCode });
      yield* sql`
        INSERT INTO orchestration_v2_projection_turn_items
          (turn_item_id, thread_id, ordinal, type, status, updated_at, payload_json)
        VALUES (${`item-${at}`}, ${threadId}, ${at}, 'command_execution', 'completed',
          '2026-01-01T00:00:00.000Z', ${payload})
      `;
    }
    const fox = yield* FoxFind.FoxFind;
    return yield* fox.find({ projectId, ...input });
  }).pipe(
    Effect.provide(
      FoxFind.layer.pipe(
        Layer.provide(
          layerFoxWorkspace(
            root,
            ({ command, args }) =>
              Effect.succeed(
                command === "git"
                  ? exited("", 128)
                  : exited(args[0] === "status" ? statusJson(root) : answer),
              ),
            undefined,
            undefined,
            { id: threadId, projectId, worktreePath: null } as OrchestrationV2ThreadShell,
          ),
        ),
        Layer.provideMerge(SqlitePersistence.layerMemory),
      ),
    ),
  );

it.effect(
  "finds functions at their line and whole files, and drops paths outside the project",
  () =>
    Effect.gen(function* () {
      const { rows } = yield* findWith(
        [
          "c:12 fn main  src/bin.ts:7  refs:2",
          "f:1b package.json:1  [code 140B]",
          "c:13 fn away  ../away.ts:3",
          "no more",
        ].join("\n"),
        { query: "where do we start" },
      );
      assert.deepEqual(rows, [
        { name: "main", path: "src/bin.ts", line: 7, failed: false },
        { name: "package.json", path: "package.json", line: 1, failed: false },
      ]);
    }),
);

const failure = " FAIL  src/fox/failedTests.test.ts > starts\n ❯ src/fox/failedTests.test.ts:9:3\n";

it.effect("puts the tests that failed in the last run first", () =>
  Effect.gen(function* () {
    const { rows } = yield* findWith(
      "",
      { query: "open the failing test", threadId, failed: true },
      [{ output: failure, exitCode: 1 }],
    );
    assert.equal(rows[0]?.failed, true);
    assert.equal(rows[0]?.path, "src/fox/failedTests.test.ts");
    assert.equal(rows[0]?.line, 9);
  }),
);

it.effect("names no failed test once a later run passed", () =>
  Effect.gen(function* () {
    const { rows } = yield* findWith("", { query: "failing test", threadId, failed: true }, [
      { output: failure, exitCode: 1 },
      { output: "all good", exitCode: 0 },
    ]);
    assert.deepEqual(rows, []);
  }),
);
