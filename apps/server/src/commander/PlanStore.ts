import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  isPlanAppOpen,
  type Plan,
  PlanAppResult,
  PlanApp,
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

/** Why a run ended that the person stopped. Nobody has to tell them of it. */
export const STOPPED = "The plan was stopped.";
export const TURNED_ON_ANEW = "The plan was turned on anew.";
export const BY_PERSON: ReadonlySet<string> = new Set([STOPPED, TURNED_ON_ANEW]);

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
  readonly start_position: number;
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
  readonly created_at: string;
  readonly ended_at: string | null;
}

/** One project of a run, with the commit its agent reads the change from. */
export interface RunApp {
  readonly app: PlanApp;
  readonly stepId?: string | undefined;
  readonly from: string;
  /** What an earlier run made of a part of this change, when the project does not have it yet. */
  readonly earlier?: string | undefined;
}

// Workflow steps can share a project. Legacy rows keep their project ID as the key.
export const resultKey = ({
  project,
  stepId,
}: {
  readonly project: string;
  readonly stepId?: string | undefined;
}) => (stepId === undefined ? project : `step:${stepId}`);

const emptyResult = ({ app, from, earlier, stepId }: RunApp): PlanAppResult => ({
  project: app.project,
  ...(stepId === undefined ? {} : { stepId }),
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
  from,
  ...(earlier === undefined ? {} : { earlier }),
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
  const authorizedRun = Effect.fnUntraced(function* (runId: string) {
    const rows = yield* sql<RunRecord>`
      SELECT r.* FROM commander_runs r
      JOIN commander_approvals a ON a.approval_id = r.approval_id
        AND a.plan_id = r.plan_id AND a.version = r.version AND a.kind = r.kind
      JOIN commander_plans p ON p.plan_id = r.plan_id
      WHERE r.run_id = ${runId} AND r.state <> 'ended'
        AND (r.kind = 'try' OR (p.state = 'on' AND p.approval_id = r.approval_id))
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
    readonly apps: ReadonlyArray<RunApp>;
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
        VALUES (${input.runId}, ${resultKey({ project: app.app.project, stepId: app.stepId })}, ${position}, ${encodeResult(emptyResult(app))})
      `,
      { discard: true },
    );
  });

  return {
    changed,
    transaction: <A, R>(effect: Effect.Effect<A, never, R>) =>
      Effect.orDie(sql.withTransaction(effect)),
    liveCommanderChat: sql<{ readonly thread_id: ThreadId }>`
      SELECT t.thread_id FROM commander_chat c
      JOIN orchestration_v2_projection_threads t ON t.thread_id = c.thread_id
      WHERE t.archived_at IS NULL AND t.deleted_at IS NULL
    `.pipe(
      Effect.map((rows) => rows[0]?.thread_id),
      Effect.orDie,
    ),
    isCommanderChat: (threadId: ThreadId) =>
      sql`
        SELECT thread_id FROM commander_chat WHERE thread_id = ${threadId}
      `.pipe(
        Effect.map((rows) => rows.length > 0),
        Effect.orDie,
      ),
    registerCommanderChat: (threadId: ThreadId) =>
      sql`
        INSERT INTO commander_chat (singleton, thread_id)
        SELECT 1, thread_id FROM orchestration_v2_projection_threads
        WHERE thread_id = ${threadId} AND archived_at IS NULL AND deleted_at IS NULL
        ON CONFLICT(singleton) DO UPDATE SET thread_id = excluded.thread_id
        WHERE commander_chat.thread_id = excluded.thread_id OR NOT EXISTS (
          SELECT 1 FROM orchestration_v2_projection_threads
          WHERE thread_id = commander_chat.thread_id AND archived_at IS NULL AND deleted_at IS NULL
        )
        RETURNING thread_id
      `.pipe(
        Effect.map((rows) => rows.length > 0),
        Effect.orDie,
      ),
    moveCommanderChat: (from: ThreadId, to: ThreadId) =>
      sql
        .withTransaction(
          Effect.andThen(
            sql`UPDATE commander_chat SET thread_id = ${to} WHERE thread_id = ${from}`,
            sql`UPDATE commander_plans SET thread_id = ${to} WHERE thread_id = ${from}`,
          ),
        )
        .pipe(Effect.orDie),
    list: (where: { readonly threadId?: ThreadId } = {}) =>
      Effect.flatMap(recordsOf(where), Effect.forEach(planOf)),
    overview: (projectId?: ProjectId) =>
      sql<{
        readonly plan_id: string;
        readonly thread_id: string | null;
        readonly state: PlanState;
        readonly updated_at: string;
        readonly title: string;
        readonly project_id: string;
        readonly run_state: "queued" | "running" | null;
      }>`
        SELECT p.plan_id, p.thread_id, p.state, p.updated_at,
               json_extract(v.body_json, '$.title') AS title,
               COALESCE(${projectId ?? null}, json_extract(v.body_json, '$.when.project'),
                 json_extract(v.body_json, '$.trigger.project'), json_extract(v.body_json, '$.steps[0].project')) AS project_id, r.state AS run_state
        FROM commander_plans p
        JOIN commander_plan_versions v ON v.plan_id = p.plan_id AND v.version = p.version
        LEFT JOIN commander_runs r ON r.plan_id = p.plan_id AND r.state <> 'ended'
        WHERE p.state <> 'off'
          ${
            projectId === undefined
              ? sql``
              : sql`AND (json_extract(v.body_json, '$.when.project') = ${projectId}
            OR json_extract(v.body_json, '$.trigger.project') = ${projectId}
            OR EXISTS (SELECT 1 FROM json_each(v.body_json, '$.steps') AS step
                       WHERE json_extract(step.value, '$.project') = ${projectId}))`
          }
      `.pipe(
        Effect.orDie,
        Effect.map((rows) =>
          rows.map((row) => ({
            planId: row.plan_id,
            threadId: row.thread_id === null ? null : ThreadId.make(row.thread_id),
            projectId: ProjectId.make(row.project_id),
            updatedAt: row.updated_at,
            title: row.title,
            state: row.state,
            runState: row.run_state,
          })),
        ),
      ),
    get: Effect.fnUntraced(function* (planId: string) {
      const [row] = yield* recordsOf({ planId });
      return row === undefined ? undefined : yield* planOf(row);
    }),
    any: sql`
      SELECT 1 FROM commander_plans UNION ALL SELECT 1 FROM commander_cancels LIMIT 1
    `.pipe(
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
    /**
     * Records a person's yes to one version and turns that version on. From `seen` on it starts
     * anew. Without it the plan goes on where it was, with what it still has to do.
     */
    turnOn: (planId: string, version: number, by: Approver, seen: string | null) =>
      announced(
        sql.withTransaction(
          Effect.gen(function* () {
            const approvalId = yield* approve(planId, version, "run", by);
            yield* sql`
              UPDATE commander_plans
              SET state = 'on', approval_id = ${approvalId}, updated_at = ${yield* now}
              WHERE plan_id = ${planId}
            `;
            if (seen === null) return;
            yield* sql`
              UPDATE commander_plans SET seen_commit = ${seen}, look_json = NULL,
                start_position = (SELECT COALESCE(MAX(position), 0) FROM commander_runs)
              WHERE plan_id = ${planId}
            `;
          }),
        ),
      ),
    /** Always leaves its mark, so that a yes given before it can tell. */
    turnOff: (planId: string) =>
      announced(
        Effect.flatMap(
          now,
          (at) => sql`
            UPDATE commander_plans SET updated_at = ${at},
              state = CASE WHEN state IN ('on', 'paused') THEN 'off' ELSE state END
            WHERE plan_id = ${planId}
          `,
        ),
      ),
    /**
     * Only while the plan still runs under this yes. A newer one is not to blame, and one that is
     * being given stays good: so this does not count as a change of the plan.
     */
    pause: (planId: string, approvalId: number) =>
      announced(
        sql`
          UPDATE commander_plans SET state = 'paused'
          WHERE plan_id = ${planId} AND state = 'on' AND approval_id = ${approvalId}
        `,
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
                  start: Number(row.start_position),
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
    runsSince: (planId: string, since: string, includesTries: boolean) =>
      sql<{ count: number }>`
        SELECT COUNT(*) AS count FROM commander_runs
        WHERE plan_id = ${planId} AND (kind = 'run' OR ${includesTries ? 1 : 0} = 1) AND created_at > ${since}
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
    /** Notes that the branch moved without a change for this plan. */
    passOver: (planId: string, approvalId: number, head: string) =>
      Effect.orDie(sql`
        UPDATE commander_plans SET seen_commit = ${head}
        WHERE plan_id = ${planId} AND approval_id = ${approvalId}
      `),
    /** How the newest run since the plan was turned on ended for one project. */
    lastResult: (planId: string, start: number, project: string) =>
      sql<{
        readonly status: PlanAppResult["status"];
        readonly problem: PlanAppResult["problem"];
        readonly commit: string | null;
        readonly earlier: string | null;
        readonly from: string;
        readonly approval_id: number;
      }>`
        SELECT json_extract(a.result_json, '$.status') AS status,
          json_extract(a.result_json, '$.problem') AS problem,
          json_extract(a.result_json, '$.commit') AS "commit",
          json_extract(a.result_json, '$.earlier') AS earlier, r.approval_id,
          COALESCE(json_extract(a.result_json, '$.from'), r.from_commit) AS "from"
        FROM commander_runs AS r
        JOIN commander_results AS a ON a.run_id = r.run_id AND a.project_id = ${project}
        WHERE r.plan_id = ${planId} AND r.kind = 'run' AND r.position > ${start}
        ORDER BY r.position DESC LIMIT 1
      `.pipe(
        Effect.orDie,
        Effect.map((rows) => rows[0]),
      ),
    /** Workflow runs to cancel once workflows are on again. */
    cancels: sql<{ readonly workflow_run_id: string; readonly reason: string }>`
      SELECT * FROM commander_cancels
    `.pipe(Effect.orDie),
    cancelled: (workflowRunId: string) =>
      Effect.orDie(sql`DELETE FROM commander_cancels WHERE workflow_run_id = ${workflowRunId}`),
    allow: (app: {
      readonly sessionId: string;
      readonly proofKey: string | null;
      readonly label: string;
    }) =>
      announced(
        Effect.flatMap(
          now,
          (at) => sql`
            INSERT OR REPLACE INTO commander_approvers (session_id, proof_key, label, allowed_at)
            VALUES (${app.sessionId}, ${app.proofKey}, ${app.label}, ${at})
          `,
        ),
      ),
    /**
     * A device that signs in again has a new session and the same key. Revoking the session that
     * was allowed takes the right away.
     */
    isAllowed: (sessionId: string, proofKey: string | null) =>
      sql`
        SELECT 1 FROM commander_approvers AS a
        WHERE (a.session_id = ${sessionId} OR a.proof_key = ${proofKey})
          AND NOT EXISTS (
            SELECT 1 FROM auth_sessions AS s
            WHERE s.session_id = a.session_id AND s.revoked_at IS NOT NULL
          )
        LIMIT 1
      `.pipe(
        Effect.orDie,
        Effect.map((rows) => rows.length > 0),
      ),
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
            const row = yield* authorizedRun(runId);
            if (
              row === undefined ||
              (row.workflow_run_id !== null && row.workflow_run_id !== workflowRunId)
            )
              return undefined;
            yield* sql`
              UPDATE commander_runs SET state = 'running', workflow_run_id = ${workflowRunId}
              WHERE run_id = ${runId}
            `;
            const body = yield* bodyAt(row.plan_id, Number(row.version));
            return body === undefined ? undefined : { row, body };
          }),
        ),
      ),
    authorizedRun,
    mayStartAgent: (runId: string, workflowRunId: string) =>
      Effect.map(
        authorizedRun(runId),
        (row) => row?.state === "running" && row.workflow_run_id === workflowRunId,
      ),
    isOpen: (runId: string) =>
      sql`SELECT 1 FROM commander_runs WHERE run_id = ${runId} AND state <> 'ended'`.pipe(
        Effect.orDie,
        Effect.map((rows) => rows.length > 0),
      ),
    result: Effect.fnUntraced(function* (runId: string, project: string) {
      const rows = yield* sql<{ result_json: string }>`
        SELECT result_json FROM commander_results
        WHERE run_id = ${runId} AND project_id = ${project}
      `.pipe(Effect.orDie);
      return rows[0] === undefined ? undefined : decodeResult(rows[0].result_json);
    }),
    /** An ended run keeps its answers, whatever a step that was still going finds. */
    saveResult: (runId: string, result: PlanAppResult) =>
      announced(sql`
        UPDATE commander_results SET result_json = ${encodeResult(result)}
        WHERE run_id = ${runId} AND project_id = ${resultKey(result)}
          AND EXISTS (
            SELECT 1 FROM commander_runs WHERE run_id = ${runId} AND state <> 'ended'
          )
      `),
    /**
     * Ends a run. An app without an answer is said to be unfinished, never left out.
     * `cancels` is its workflow run, which is then stopped as well.
     */
    endRun: (runId: string, detail: string | null, cancels: string | null = null) =>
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
                WHERE run_id = ${runId} AND project_id = ${resultKey(result)}
              `;
            }
            yield* sql`
              UPDATE commander_runs
              SET state = 'ended', ended_at = ${yield* now}
              WHERE run_id = ${runId} AND state <> 'ended'
            `;
            if (cancels === null) return;
            yield* sql`
              INSERT OR REPLACE INTO commander_cancels (workflow_run_id, reason)
              VALUES (${cancels}, ${detail ?? ""})
            `;
          }),
        ),
      ),
    /** Looks back only to the newest yes: turning a plan on again gives it two new tries. */
    resultBefore: (
      row: { readonly run_id: string; readonly approval_id: number },
      project: string,
    ) =>
      sql<{ result_json: string }>`
        SELECT a.result_json FROM commander_runs AS r
        JOIN commander_results AS a ON a.run_id = r.run_id AND a.project_id = ${project}
        WHERE r.approval_id = ${row.approval_id}
          AND r.position < (SELECT position FROM commander_runs WHERE run_id = ${row.run_id})
        ORDER BY r.position DESC LIMIT 1
      `.pipe(
        Effect.orDie,
        Effect.map((rows) =>
          rows[0] === undefined ? undefined : decodeResult(rows[0].result_json),
        ),
      ),
    /** The chat that made a commit. */
    threadOf: (planId: string, project: ProjectId, commit: string) =>
      sql<{ thread: string | null }>`
        SELECT json_extract(a.result_json, '$.threadId') AS thread FROM commander_runs AS r
        JOIN commander_results AS a ON a.run_id = r.run_id AND a.project_id = ${project}
        WHERE r.plan_id = ${planId} AND json_extract(a.result_json, '$.commit') = ${commit}
        ORDER BY r.position LIMIT 1
      `.pipe(
        Effect.orDie,
        Effect.map((rows) => (rows[0]?.thread ? ThreadId.make(rows[0].thread) : null)),
      ),
    /** Every folder a version of the plan followed. */
    foldersOf: (planId: string) =>
      sql<{ folder: string | null }>`
        SELECT DISTINCT COALESCE(json_extract(body_json, '$.when.folder'), json_extract(body_json, '$.trigger.folder')) AS folder
        FROM commander_plan_versions WHERE plan_id = ${planId}
      `.pipe(
        Effect.orDie,
        Effect.map((rows) => rows.flatMap(({ folder }) => (folder === null ? [] : [folder]))),
      ),
  };
});

export class PlanStore extends Context.Service<PlanStore, Effect.Success<typeof make>>()(
  "t3/commander/PlanStore",
) {}
export const layer = Layer.effect(PlanStore, make);
