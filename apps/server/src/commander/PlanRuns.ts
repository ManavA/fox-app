// What a plan's workflow asks of the server. The workflow only orders the work: these functions
// decide what counts as passed, from Git and from commands that Fox runs itself.
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { PlanApp, PlanAppResult, PlanProblem } from "@t3tools/contracts/commander";
import type { GoalCheck, GoalCheckResult } from "@t3tools/contracts/goal";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { editedTestFiles, failureSignature, runCheck } from "../goals/GoalChecks.ts";
import { ProcessRunner } from "../processRunner.ts";
import { checkEnvironment } from "./checkEnvironment.ts";
import { makePlanGit, type PlanGitError } from "./planGit.ts";
import { appPrompt } from "./planPrompts.ts";
import * as PlanStore from "./PlanStore.ts";

/** The name of the built-in workflow that carries out plans. */
export const ACROSS_PROJECTS = "across-projects";

export const Begun = Schema.Struct({
  refused: Schema.NullOr(Schema.String),
  title: Schema.String,
  apps: Schema.Array(Schema.Struct({ project: Schema.String, name: Schema.String })),
  atOnce: Schema.Int,
  minutes: Schema.Int,
  model: Schema.Struct({
    instanceId: Schema.String,
    model: Schema.String,
    options: Schema.optionalKey(Schema.Json),
  }),
  mode: Schema.String,
});
export type Begun = typeof Begun.Type;

/** What the agent needs to start, or nothing when the app has its answer already. */
export const Prepared = Schema.Struct({
  start: Schema.NullOr(Schema.Struct({ base: Schema.String, brief: Schema.String })),
});
export type Prepared = typeof Prepared.Type;

export const AgentReport = Schema.Struct({
  outcome: Schema.Literals(["done", "nothing-to-do", "stuck"]),
  commit: Schema.NullOr(Schema.String),
  summary: Schema.String,
});
export const AgentEnd = Schema.Struct({
  threadId: Schema.NullOr(Schema.String),
  report: Schema.NullOr(AgentReport),
  reason: Schema.NullOr(Schema.String),
});
export type AgentEnd = typeof AgentEnd.Type;

const PACKAGE_JSON = /(?:^|\/)package\.json$/u;
const CHECK_FIELDS = ["scripts", "jest", "vitest", "mocha", "ava", "tap", "babel", "nyc", "c8"];
const readPackage = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json)),
);
/** A new version of a library changes `package.json`, which says nothing about the checks. */
const checksIn = (text: string) =>
  Option.match(readPackage(text), {
    onNone: () => text,
    onSome: (found) => JSON.stringify(CHECK_FIELDS.map((field) => found[field] ?? null)),
  });

const allPassed = (results: ReadonlyArray<GoalCheckResult>) =>
  results.length > 0 && results.every(({ status }) => status === "passed");

export const makePlanRuns = Effect.fn("PlanRuns.make")(function* (
  /** The folder of a chat's own copy. */
  copyOf: (threadId: string) => Effect.Effect<string | null>,
) {
  const store = yield* PlanStore.PlanStore;
  const git = yield* makePlanGit;
  const environment = yield* HostProcess.Environment;
  const services = yield* Effect.context<ProcessRunner>();

  const planOf = Effect.fnUntraced(function* (runId: string, project: string) {
    const found = yield* store.run(runId);
    if (found === undefined || found.row.state !== "running") return undefined;
    const body = yield* store.bodyAt(found.row.plan_id, Number(found.row.version));
    const app = body?.apps.find((candidate) => candidate.project === project);
    const result = yield* store.result(runId, project);
    return body === undefined || app === undefined || result === undefined
      ? undefined
      : { ...found, body, app, result };
  });

  const runChecks = Effect.fnUntraced(function* (cwd: string, app: PlanApp) {
    const variables = checkEnvironment(environment, app.env);
    const results: Array<GoalCheckResult> = [];
    for (const command of [...(app.prepare === undefined ? [] : [app.prepare]), ...app.checks]) {
      const result = yield* runCheck(cwd, { type: "command", command }, variables);
      const prepares = results.length === 0 && app.prepare !== undefined;
      if (prepares && result.status === "passed") {
        results.push(result);
        continue;
      }
      // Without its install a check says nothing about the code.
      results.push(prepares ? { ...result, status: "cannot-run" } : result);
      if (prepares) break;
    }
    return results;
  }, Effect.provideContext(services));

  const unfinished = (
    result: PlanAppResult,
    problem: PlanProblem,
    detail: string | null,
  ): PlanAppResult => ({ ...result, status: "not-finished", problem, detail });

  const orGitProblem = (runId: string, project: string) => (error: PlanGitError) =>
    Effect.gen(function* () {
      const result = yield* store.result(runId, project);
      if (result === undefined) return;
      yield* store.saveResult(
        runId,
        error.problem === "unreachable"
          ? { ...result, status: "unreachable", problem: null, detail: error.detail }
          : unfinished(result, "git", error.detail),
      );
    });

  const begin = Effect.fn("PlanRuns.begin")(function* (runId: string, workflowRunId: string) {
    const claimed = yield* store.claim(runId, workflowRunId);
    if (claimed === undefined) {
      return {
        refused: "Nobody turned this plan on, or another run has it.",
        title: "",
        apps: [],
        atOnce: 1,
        minutes: 1,
        model: { instanceId: "", model: "" },
        mode: "approval-required",
      } satisfies Begun;
    }
    const { body } = claimed;
    const { run } = (yield* store.run(runId))!;
    return {
      refused: null,
      title: body.title,
      apps: run.apps.map(({ project, name }) => ({ project, name })),
      atOnce: body.limits.atOnce,
      minutes: body.limits.minutes,
      model: {
        instanceId: body.agent.instanceId,
        model: body.agent.model,
        ...(body.agent.options === undefined
          ? {}
          : { options: body.agent.options as unknown as Schema.Json }),
      },
      mode: body.mode,
    } satisfies Begun;
  });

  /** Checks the app as it is, before anything changes, so a later failure can be told from an old one. */
  const prepare = Effect.fn("PlanRuns.prepare")(
    function* (runId: string, project: string) {
      const found = yield* planOf(runId, project);
      if (found === undefined) return { start: null } satisfies Prepared;
      const { body, app, run, row } = found;
      const folder = yield* git.folderOf(ProjectId.make(project));
      const base = found.result.base ?? (yield* git.commitOf(folder, "HEAD"));
      if (base === "") {
        yield* store.saveResult(
          runId,
          unfinished(found.result, "git", "The project has no commit to start from."),
        );
        return { start: null } satisfies Prepared;
      }
      const libraryFolder = yield* git.bring(row.plan_id, body.when);
      const started: PlanAppResult = { ...found.result, status: "checking-before", base };
      yield* store.saveResult(runId, started);
      const before = yield* git.inCleanCopy(folder, base, `${runId}/${project}-before`, (cwd) =>
        runChecks(cwd, app),
      );
      yield* store.saveResult(runId, { ...started, status: "working", before });
      return {
        start: {
          base,
          brief: appPrompt({
            plan: body,
            app,
            libraryFolder,
            from: run.from,
            to: run.to,
            kind: run.kind,
          }),
        },
      } satisfies Prepared;
    },
    (effect, runId, project) =>
      effect.pipe(
        Effect.catchTags({
          PlanGitError: (error) =>
            Effect.as(orGitProblem(runId, project)(error), { start: null } satisfies Prepared),
        }),
      ),
  );

  const changedChecks = Effect.fnUntraced(function* (
    folder: string,
    app: PlanApp,
    from: string,
    to: string,
  ) {
    const { files, added } = yield* git.changedFiles(folder, from, to);
    const commands = [...(app.prepare === undefined ? [] : [app.prepare]), ...app.checks];
    const checks = commands.map((command): GoalCheck => ({ type: "command", command }));
    const tests = yield* Effect.filter(editedTestFiles(files, checks, added), (file) =>
      PACKAGE_JSON.test(file)
        ? Effect.zipWith(
            git.fileAt(folder, from, file),
            git.fileAt(folder, to, file),
            (before, after) => checksIn(before) !== checksIn(after),
          )
        : Effect.succeed(true),
    );
    return { tests, files: files.length };
  });

  /** The agent's report is only a pointer to a commit. Everything else is looked at here. */
  const settle = Effect.fn("PlanRuns.settle")(
    function* (runId: string, project: string, end: AgentEnd) {
      const found = yield* planOf(runId, project);
      if (found === undefined) return;
      const { app } = found;
      const threadId = end.threadId ? ThreadId.make(end.threadId) : null;
      const result: PlanAppResult = { ...found.result, threadId };
      const save = (next: PlanAppResult) => store.saveResult(runId, next);
      const { report } = end;
      if (report === null) return yield* save(unfinished(result, "agent-failed", end.reason));
      if (report.outcome === "stuck") {
        return yield* save(unfinished(result, "agent-stuck", report.summary));
      }
      const folder = yield* git.folderOf(ProjectId.make(project));
      const base = result.base!;
      const copy = threadId === null ? null : yield* copyOf(threadId);
      if (copy === null) return yield* save(unfinished(result, "no-commit", report.summary));
      const head = yield* git.commitOf(copy, "HEAD");
      // What the person would add is the copy as it is, so it must be what was checked.
      if (!(yield* git.isUntouched(copy))) {
        return yield* save(unfinished(result, "uncommitted", report.summary));
      }
      if (report.outcome === "nothing-to-do" || report.commit === null || head === base) {
        if (head !== base) return yield* save(unfinished(result, "other-commit", report.summary));
        if (report.outcome === "done") {
          return yield* save(unfinished(result, "no-commit", report.summary));
        }
        return yield* save({
          ...result,
          files: 0,
          detail: report.summary,
          status: allPassed(result.before)
            ? "unchanged"
            : result.before.some(({ status }) => status === "failed")
              ? "failed"
              : "not-checked",
        });
      }
      const commit = yield* git.commitOf(folder, report.commit);
      if (commit === "") return yield* save(unfinished(result, "no-commit", report.summary));
      if (commit !== head) return yield* save(unfinished(result, "other-commit", report.summary));
      if (!(yield* git.isBasedOn(folder, base, commit))) {
        return yield* save(unfinished(result, "not-based", report.summary));
      }
      const { tests, files } = yield* changedChecks(folder, app, base, commit);
      const checking: PlanAppResult = {
        ...result,
        status: "checking",
        detail: report.summary,
        commit,
        files,
        changedTests: tests,
      };
      yield* save(checking);
      const after = yield* git.inCleanCopy(folder, commit, `${runId}/${project}-after`, (cwd) =>
        runChecks(cwd, app),
      );
      yield* save({
        ...checking,
        after,
        status: allPassed(after)
          ? tests.length > 0
            ? "passed-tests-changed"
            : "passed"
          : after.some(({ status }) => status === "failed")
            ? "failed"
            : "not-checked",
      });
    },
    (effect, runId, project) =>
      effect.pipe(Effect.catchTags({ PlanGitError: orGitProblem(runId, project) })),
  );

  const finish = Effect.fn("PlanRuns.finish")(function* (
    runId: string,
    workflowRunId: string,
    reason: string | null,
  ) {
    const found = yield* store.run(runId);
    if (found?.row.state !== "running" || found.row.workflow_run_id !== workflowRunId) return;
    const failed = found.run.apps.filter(({ status }) => status === "failed");
    const failure =
      failed.length === 0
        ? null
        : failed.map((app) => `${app.project}\n${failureSignature(app.after)}`).join("\n\n");
    yield* store.endRun(runId, failure, reason);
    if (
      failure !== null &&
      found.row.kind === "run" &&
      (yield* store.failureBefore(found.row)) === failure
    ) {
      yield* store.setState(found.row.plan_id, "paused");
    }
  });

  return { begin, prepare, settle, finish };
});

export class PlanRuns extends Context.Service<
  PlanRuns,
  Effect.Success<ReturnType<typeof makePlanRuns>>
>()("t3/commander/PlanRuns") {}

export const layer = Layer.effect(
  PlanRuns,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return yield* makePlanRuns((threadId) =>
      sql<{ readonly worktree: string | null }>`
        SELECT json_extract(payload_json, '$.worktreePath') AS worktree
        FROM orchestration_v2_projection_threads WHERE thread_id = ${threadId}
      `.pipe(
        Effect.orDie,
        Effect.map((rows) => rows[0]?.worktree ?? null),
      ),
    );
  }),
);
export type PlanRunsService = PlanRuns["Service"];
