import { FoxError, type FoxFindInput, type FoxFindResult } from "@t3tools/contracts/fox";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { parseFoxSymbolMatches } from "../project/FoxCodeGraphOutput.ts";
import * as FoxWorkspace from "../project/FoxWorkspace.ts";
import { readFailedTests } from "./failedTests.ts";

export class FoxFind extends Context.Service<
  FoxFind,
  {
    /** Code by meaning, and with `failed` the tests that failed in the chat's last test run. */
    readonly find: (input: FoxFindInput) => Effect.Effect<FoxFindResult, FoxError>;
  }
>()("t3/fox/FoxFind") {}

const fileRow = /^\s*~?f:[\da-f]+ (.+?):1(?: {2}\[[^\]]+\])?$/u;

/** Code and files in the order `fox find` ranks them. */
export const parseFindRows = (output: string) =>
  output.split("\n").flatMap((row) => {
    const path = fileRow.exec(row)?.[1];
    return path === undefined
      ? parseFoxSymbolMatches(row)
      : [{ name: path.slice(path.lastIndexOf("/") + 1), path, line: 1 }];
  });

const ROWS = 12;
const COMMANDS_READ = 40;

const make = Effect.gen(function* () {
  const { resolve, inspect, run, localize } = yield* FoxWorkspace.FoxWorkspace;
  const sql = yield* SqlClient.SqlClient;

  const lastFailedTests = Effect.fn("FoxFind.lastFailedTests")(function* (threadId: string) {
    const commands = yield* sql<{ readonly output: string | null; readonly failed: number }>`
      SELECT
        substr(json_extract(payload_json, '$.output'), -40000) AS output,
        coalesce(json_extract(payload_json, '$.exitCode'), 0) <> 0
          OR json_extract(payload_json, '$.outputIndicatesFailure') IS 1 AS failed
      FROM orchestration_v2_projection_turn_items
      WHERE thread_id = ${threadId} AND type = 'command_execution' AND json_valid(payload_json)
        AND json_extract(payload_json, '$.input') LIKE '%test%'
      ORDER BY rowid DESC LIMIT ${COMMANDS_READ}
    `.pipe(
      Effect.tapError((error) => Effect.logWarning("Could not read the last test run", error)),
      Effect.mapError(() => new FoxError({ reason: "failed" })),
    );
    // Only the newest run counts: a test that passed since then is no longer failing.
    const [last] = commands;
    return last?.failed ? readFailedTests(last.output ?? "") : [];
  });

  const find = Effect.fn("FoxFind.find")(function* (input: FoxFindInput) {
    const cwd = yield* resolve({ projectId: input.projectId, threadId: input.threadId });
    const top = { cwd, prefix: "" };
    const failed =
      input.failed === true && input.threadId !== undefined
        ? yield* lastFailedTests(input.threadId)
        : [];
    const query = input.query.replace(/^[-%\s]+/u, "").trim();
    const matches =
      query === ""
        ? []
        : yield* inspect(cwd).pipe(
            Effect.flatMap(({ executable }) =>
              run(executable, cwd, ["find", query, "--limit", String(ROWS), "--budget", "4000"]),
            ),
            Effect.map((output) => (output.code === 0 ? parseFindRows(output.stdout) : [])),
            // Without FoxDB the failed tests still show.
            Effect.catch((error) => (failed.length > 0 ? Effect.succeed([]) : Effect.fail(error))),
            Effect.mapError((error) =>
              error._tag === "FoxError" ? error : new FoxError({ reason: "failed" }),
            ),
          );
    const rows = yield* Effect.forEach(
      [
        ...failed.map((row) => ({ ...row, failed: true })),
        ...matches.map((row) => ({ ...row, failed: false })),
      ],
      (row) => localize(top, row),
      { concurrency: 8 },
    );
    return { rows: rows.filter((row) => row !== null) };
  });

  return FoxFind.of({ find });
});

export const layer = Layer.effect(FoxFind, make);
