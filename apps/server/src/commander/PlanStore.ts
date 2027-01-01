import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  isPlanAppOpen,
  type Plan,
  PlanAppResult,
  PlanBody,
  PlanLook,
  type PlanRun,
  type PlanState,
} from "@t3tools/contracts/commander";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

const BodyJson = Schema.fromJsonString(Schema.toCodecJson(PlanBody));
const LookJson = Schema.fromJsonString(PlanLook);
const ResultJson = Schema.fromJsonString(PlanAppResult);
const encodeBody = Schema.encodeSync(BodyJson);
const decodeBody = Schema.decodeSync(BodyJson);
const encodeLook = Schema.encodeSync(LookJson);
const decodeLook = Schema.decodeSync(LookJson);
const encodeResult = Schema.encodeSync(ResultJson);
const decodeResult = Schema.decodeSync(ResultJson);

const RUNS_SHOWN = 5;

/** Who said yes. Only `Commander` makes one, from a session that `mayApprovePlans` let through. */
export interface Approver {
  readonly sessionId: string;
  readonly label: string;
}

interface PlanRecord {
  readonly plan_id: string;
  readonly thread_id: string | null;
  readonly state: PlanState;
  readonly version: number;
  readonly approval_id: number | null;
  readonly seen_commit: string | null;
  readonly look_json: string | null;
  readonly updated_at: string;
  readonly body_json: string;
}
interface ApprovalRecord {
  readonly approval_id: number;
  readonly plan_id: string;
  readonly version: number;
  readonly kind: "try" | "run";
  readonly label: string;
  readonly given_at: string;
}
interface RunRecord {
  readonly run_id: string;
  readonly plan_id: string;
  readonly version: number;
  readonly kind: "try" | "run";
  readonly approval_id: number;
  readonly from_commit: string;
  readonly to_commit: string;
  readonly state: PlanRun["state"];
  readonly workflow_run_id: string | null;
  readonly failure: string | null;
  readonly created_at: string;
  readonly ended_at: string | null;
}

const emptyResult = (app: PlanBody["apps"][number]): PlanAppResult => ({
  project: app.project,
  name: app.name,
  status: "waiting",
  problem: null,
  detail: null,
  base: null,
  commit: null,
  threadId: null,
  before: [],
  after: [],
  changedTests: [],
  files: null,
});

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const changed = yield* PubSub.sliding<void>(1);
  const announced = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.tap(Effect.orDie(effect), () => PubSub.publish(changed, undefined));
  const now = Effect.map(DateTime.now, DateTime.formatIso);

  const resultsOf = Effect.fnUntraced(function* (runId: string) {
    const rows = yield* sql<{ result_json: string }>`
      SELECT result_json FROM commander_results WHERE run_id = ${runId} ORDER BY position
    `.pipe(Effect.orDie);
    return rows.map((row) => decodeResult(row.result_json));
  });
  const runOf = Effect.fnUntraced(function* (row: RunRecord): Effect.fn.Return<PlanRun> {
    return {
      runId: row.run_id,
      version: Number(row.version),
      kind: row.kind,
      from: row.from_commit,
      to: row.to_commit,
      state: row.state,
      startedAt: row.created_at,
      endedAt: row.ended_at,
      apps: yield* resultsOf(row.run_id),
    };
  });
  const runRecord = Effect.fnUntraced(function* (runId: string) {
    const rows = yield* sql<RunRecord>`SELECT * FROM commander_runs WHERE run_id = ${runId}`.pipe(
      Effect.orDie,
    );
    return rows[0];
  });
  const recordsOf = Effect.fnUntraced(function* (where: {
    readonly planId?: string;
    readonly threadId?: ThreadId;
    readonly state?: PlanState;
  }) {
    return yield* sql<PlanRecord>`
      SELECT p.*, v.body_json FROM commander_plans AS p
      JOIN commander_plan_versions AS v ON v.plan_id = p.plan_id AND v.version = p.version
      WHERE ${sql.and([
        sql`1 = 1`,
        ...(where.planId === undefined ? [] : [sql`p.plan_id = ${where.planId}`]),
        ...(where.threadId === undefined ? [] : [sql`p.thread_id = ${where.threadId}`]),
        ...(where.state === undefined ? [] : [sql`p.state = ${where.state}`]),
      ])}
      ORDER BY p.position DESC LIMIT 100
    `.pipe(Effect.orDie);
  });
  const approvalAt = Effect.fnUntraced(function* (approvalId: number) {
    const rows = yield* sql<ApprovalRecord>`
      SELECT * FROM commander_approvals WHERE approval_id = ${approvalId}
    `.pipe(Effect.orDie);
    return rows[0];
  });
  const planOf = Effect.fnUntraced(function* (row: PlanRecord): Effect.fn.Return<Plan> {
    const approval = row.approval_id === null ? undefined : yield* approvalAt(row.approval_id);
    const runs = yield* sql<RunRecord>`
      SELECT * FROM commander_runs WHERE plan_id = ${row.plan_id}
      ORDER BY position DESC LIMIT ${RUNS_SHOWN}
    `.pipe(Effect.orDie);
    return {
      planId: row.plan_id,
      threadId: row.thread_id === null ? null : ThreadId.make(row.thread_id),
      state: row.state,
      version: Number(row.version),
      body: decodeBody(row.body_json),
      approved:
        approval === undefined
          ? null
          : { version: Number(approval.version), at: approval.given_at, by: approval.label },
      look: row.look_json === null ? null : decodeLook(row.look_json),
      runs: yield* Effect.forEach(runs, runOf),
      updatedAt: row.updated_at,
    };
  });
  const bodyAt = Effect.fnUntraced(function* (planId: string, version: number) {
    const rows = yield* sql<{ body_json: string }>`
      SELECT body_json FROM commander_plan_versions
      WHERE plan_id = ${planId} AND version = ${version}
    `.pipe(Effect.orDie);
    return rows[0] === undefined ? undefined : decodeBody(rows[0].body_json);
  });
  const approve = Effect.fnUntraced(function* (
    planId: string,
    version: number,
    kind: "try" | "run",
    by: Approver,
  ) {
    const rows = yield* sql<{ approval_id: number }>`
      INSERT INTO commander_approvals (plan_id, version, kind, session_id, label, given_at)
      VALUES (${planId}, ${version}, ${kind}, ${by.sessionId}, ${by.label}, ${yield* now})
      RETURNING approval_id
    `;
    return Number(rows[0]!.approval_id);
  });
  const addRun = Effect.fnUntraced(function* (input: {
    readonly runId: string;
    readonly planId: string;
    readonly version: number;
    readonly kind: "try" | "run";
    readonly approvalId: number;
    readonly from: string;
    readonly to: string;
    readonly apps: ReadonlyArray<PlanBody["apps"][number]>;
  }) {
    yield* sql`
      INSERT INTO commander_runs
        (run_id, plan_id, version, kind, approval_id, from_commit, to_commit, state, created_at)
      VALUES (${input.runId}, ${input.planId}, ${input.version}, ${input.kind},
        ${input.approvalId}, ${input.from}, ${input.to}, 'queued', ${yield* now})
    `;
    yield* Effect.forEach(
      input.apps,
      (app, position) => sql`
        INSERT INTO commander_results (run_id, project_id, position, result_json)
        VALUES (${input.runId}, ${app.project}, ${position}, ${encodeResult(emptyResult(app))})
      `,
      { discard: true },
    );
  });

  return {
    changed,
    list: (where: { readonly threadId?: ThreadId } = {}) =>
      Effect.flatMap(recordsOf(where), Effect.forEach(planOf)),
    get: Effect.fnUntraced(function* (planId: string) {
      const [row] = yield* recordsOf({ planId });
      return row === undefined ? undefined : yield* planOf(row);
    }),
    any: sql`SELECT 1 FROM commander_plans LIMIT 1`.pipe(
      Effect.orDie,
      Effect.map((rows) => rows.length > 0),
    ),
    bodyAt,
    /** A new plan, or the next version of one. A version is never changed once it is there. */
    draft: (input: {
      readonly planId: string;
      readonly threadId: ThreadId | null;
      readonly body: PlanBody;
    }) =>
      announced(
        sql.withTransaction(
          Effect.gen(function* () {
            const at = yield* now;
            const [known] = yield* recordsOf({ planId: input.planId });
            const version = known === undefined ? 1 : Number(known.version) + 1;
            yield* sql`
              INSERT INTO commander_plan_versions (plan_id, version, body_json, created_at)
              VALUES (${input.planId}, ${version}, ${encodeBody(input.body)}, ${at})
            `;
            yield* known === undefined
              ? sql`
                  INSERT INTO commander_plans (plan_id, thread_id, state, version, updated_at)
                  VALUES (${input.planId}, ${input.threadId}, 'draft', ${version}, ${at})
                `
              : sql`
                  UPDATE commander_plans SET version = ${version}, updated_at = ${at}
                  WHERE plan_id = ${input.planId}
                `;
          }),
        ),
      ),
    /** Records a person's yes to one version and turns that version on. */
    turnOn: (planId: string, version: number, by: Approver, seen: string) =>
      announced(
        sql.withTransaction(
          Effect.gen(function* () {
            const approvalId = yield* approve(planId, version, "run", by);
            yield* sql`
              UPDATE commander_plans
              SET state = 'on', approval_id = ${approvalId}, seen_commit = ${seen},
                look_json = NULL, updated_at = ${yield* now}
              WHERE plan_id = ${planId}
            `;
          }),
        ),
      ),
    setState: (planId: string, state: "off" | "paused") =>
      announced(
        Effect.flatMap(
          now,
          (at) => sql`
            UPDATE commander_plans SET state = ${state}, updated_at = ${at}
            WHERE plan_id = ${planId} AND state = 'on'
          `,
        ),
      ),
    remove: (planId: string) =>
      announced(
        sql.withTransaction(
          Effect.all(
            [
              sql`DELETE FROM commander_results WHERE run_id IN
                (SELECT run_id FROM commander_runs WHERE plan_id = ${planId})`,
              sql`DELETE FROM commander_runs WHERE plan_id = ${planId}`,
              sql`DELETE FROM commander_approvals WHERE plan_id = ${planId}`,
              sql`DELETE FROM commander_plan_versions WHERE plan_id = ${planId}`,
              sql`DELETE FROM commander_plans WHERE plan_id = ${planId}`,
            ],
            { discard: true },
          ),
        ),
      ),
    /** The plans that are on, each with the version and the yes it runs under. */
    running: Effect.gen(function* () {
      const rows = yield* recordsOf({ state: "on" });
      const found = yield* Effect.forEach(
        rows,
        Effect.fnUntraced(function* (row) {
          const approval =
            row.approval_id === null ? undefined : yield* approvalAt(row.approval_id);
          if (approval?.kind !== "run" || approval.plan_id !== row.plan_id) return [];
          const body = yield* bodyAt(row.plan_id, Number(approval.version));
          return body === undefined || row.seen_commit === null
            ? []
            : [
                {
                  planId: row.plan_id,
                  approvalId: Number(approval.approval_id),
                  version: Number(approval.version),
                  body,
                  seen: row.seen_commit,
                  look: row.look_json === null ? null : decodeLook(row.look_json),
                },
              ];
        }),
      );
      return found.flat();
    }),
    looked: (planId: string, look: PlanLook) =>
      announced(
        sql`UPDATE commander_plans SET look_json = ${encodeLook(look)} WHERE plan_id = ${planId}`,
      ),
    runsSince: (planId: string, since: string) =>
      sql<{ count: number }>`
        SELECT COUNT(*) AS count FROM commander_runs
        WHERE plan_id = ${planId} AND kind = 'run' AND created_at > ${since}
      `.pipe(
        Effect.orDie,
        Effect.map((rows) => Number(rows[0]?.count ?? 0)),
      ),
    /** The run and the note of how far the plan has looked are written together. */
    startRun: (input: Parameters<typeof addRun>[0]) =>
      announced(
        sql.withTransaction(
          Effect.andThen(
            addRun(input),
            sql`UPDATE commander_plans SET seen_commit = ${input.to}
              WHERE plan_id = ${input.planId} AND approval_id = ${input.approvalId}`,
          ),
        ),
      ),
    startTry: (input: Omit<Parameters<typeof addRun>[0], "approvalId" | "kind">, by: Approver) =>
      announced(
        sql.withTransaction(
          Effect.gen(function* () {
            const approvalId = yield* approve(input.planId, input.version, "try", by);
            yield* addRun({ ...input, approvalId, kind: "try" });
          }),
        ),
      ),
    openRuns: sql<RunRecord>`
      SELECT * FROM commander_runs WHERE state <> 'ended' ORDER BY position
    `.pipe(Effect.orDie),
    /** Apps that no run of this version could reach since, each with the commit it still needs from. */
    missed: Effect.fnUntraced(function* (planId: string, version: number) {
      const rows = yield* sql<{ from_commit: string; result_json: string }>`
        SELECT r.from_commit, a.result_json FROM commander_runs AS r
        JOIN commander_results AS a ON a.run_id = r.run_id
        WHERE r.plan_id = ${planId} AND r.version = ${version} AND r.kind = 'run'
        ORDER BY r.position
      `.pipe(Effect.orDie);
      const missed = new Map<string, string>();
      for (const row of rows) {
        const { project, status } = decodeResult(row.result_json);
        if (status !== "unreachable") missed.delete(project);
        else if (!missed.has(project)) missed.set(project, row.from_commit);
      }
      return missed;
    }),
    run: Effect.fnUntraced(function* (runId: string) {
      const row = yield* runRecord(runId);
      return row === undefined ? undefined : { row, run: yield* runOf(row) };
    }),
    /**
     * Gives a plan run to one workflow run. Refused without a person's yes to that very version,
     * so a workflow started by hand or a second start does nothing.
     */
    claim: (runId: string, workflowRunId: string) =>
      announced(
        sql.withTransaction(
          Effect.gen(function* () {
            const row = yield* runRecord(runId);
            if (row === undefined || row.state === "ended") return undefined;
            if (row.workflow_run_id !== null && row.workflow_run_id !== workflowRunId) {
              return undefined;
            }
            const approval = yield* approvalAt(Number(row.approval_id));
            if (
              approval === undefined ||
              approval.plan_id !== row.plan_id ||
              Number(approval.version) !== Number(row.version) ||
              approval.kind !== row.kind
            ) {
              return undefined;
            }
            yield* sql`
              UPDATE commander_runs SET state = 'running', workflow_run_id = ${workflowRunId}
              WHERE run_id = ${runId}
            `;
            const body = yield* bodyAt(row.plan_id, Number(row.version));
            return body === undefined ? undefined : { row, body };
          }),
        ),
      ),
    result: Effect.fnUntraced(function* (runId: string, project: string) {
      const rows = yield* sql<{ result_json: string }>`
        SELECT result_json FROM commander_results
        WHERE run_id = ${runId} AND project_id = ${ProjectId.make(project)}
      `.pipe(Effect.orDie);
      return rows[0] === undefined ? undefined : decodeResult(rows[0].result_json);
    }),
    saveResult: (runId: string, result: PlanAppResult) =>
      announced(sql`
        UPDATE commander_results SET result_json = ${encodeResult(result)}
        WHERE run_id = ${runId} AND project_id = ${result.project}
      `),
    /** Ends a run. An app without an answer is said to be unfinished, never left out. */
    endRun: (runId: string, failure: string | null, detail: string | null) =>
      announced(
        sql.withTransaction(
          Effect.gen(function* () {
            for (const result of yield* resultsOf(runId)) {
              if (!isPlanAppOpen(result.status)) continue;
              const ended: PlanAppResult = {
                ...result,
                status: "not-finished",
                problem: "stopped",
                detail,
              };
              yield* sql`
                UPDATE commander_results SET result_json = ${encodeResult(ended)}
                WHERE run_id = ${runId} AND project_id = ${result.project}
              `;
            }
            yield* sql`
              UPDATE commander_runs
              SET state = 'ended', failure = ${failure}, ended_at = ${yield* now}
              WHERE run_id = ${runId} AND state <> 'ended'
            `;
          }),
        ),
      ),
    /** What the run before this one of the same version failed on. */
    /** Looks back only to the newest yes: turning a plan on again gives it two new tries. */
    failureBefore: (row: { readonly run_id: string; readonly approval_id: number }) =>
      sql<{ failure: string | null }>`
        SELECT failure FROM commander_runs
        WHERE approval_id = ${row.approval_id}
          AND position < (SELECT position FROM commander_runs WHERE run_id = ${row.run_id})
        ORDER BY position DESC LIMIT 1
      `.pipe(
        Effect.orDie,
        Effect.map((rows) => rows[0]?.failure ?? null),
      ),
  };
});

export class PlanStore extends Context.Service<PlanStore, Effect.Success<typeof make>>()(
  "t3/commander/PlanStore",
) {}
export const layer = Layer.effect(PlanStore, make);
