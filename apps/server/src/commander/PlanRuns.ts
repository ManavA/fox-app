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
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { editedTestFiles, failureSignature, runCheck } from "../goals/GoalChecks.ts";
import { ProcessRunner } from "../processRunner.ts";
import { checkEnvironment } from "../checkEnvironment.ts";
import { makePlanGit, PlanGitError } from "./planGit.ts";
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

/** Parts of a settings file that say how checks run. The rest is versions and the like. */
const TOOL_SETTINGS =
  /^\[+tool\.(?:pytest|coverage|ruff|mypy|pyright|black|isort|pylint|tox|nox|hatch\.envs)[^\]]*\]/u;
const PYPROJECT = /(?:^|\/)pyproject\.toml$/u;
const toolSettings = (text: string) => {
  let kept = false;
  return text
    .split("\n")
    .filter((line) => {
      if (line.startsWith("[")) kept = TOOL_SETTINGS.test(line);
      return kept && line.trim() !== "";
    })
    .join("\n");
};

const PACKAGE_JSON = /(?:^|\/)package\.json$/u;
/** Fields that say what a package is and needs. Any other can hold the settings of a tool. */
const PACKAGE_FIELDS = new Set(
  (
    "name version description keywords author contributors license repository homepage bugs funding private " +
    "main module browser types typings exports imports bin files man sideEffects engines os cpu " +
    "dependencies devDependencies peerDependencies peerDependenciesMeta optionalDependencies " +
    "bundleDependencies publishConfig"
  ).split(" "),
);
const readPackage = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json)),
);
/** A new version of a library changes `package.json`, which says nothing about the checks. */
const checksIn = (text: string) =>
  Option.match(readPackage(text), {
    onNone: () => text,
    onSome: (found) =>
      JSON.stringify(
        Object.entries(found)
          .filter(([field]) => !PACKAGE_FIELDS.has(field))
          .sort(([one], [other]) => (one < other ? -1 : 1)),
      ),
  });

/** The package scripts that a command starts, and those that they start in turn. */
const scriptsBehind = (commands: ReadonlyArray<string>, packageJson: string) => {
  const scripts = Option.match(readPackage(packageJson), {
    onNone: () => ({}) as Record<string, unknown>,
    onSome: (found) => (found.scripts ?? {}) as Record<string, unknown>,
  });
  const found = new Map<string, string>();
  const visit = (command: string) => {
    for (const word of command.split(/[\s"';&|()]+/u)) {
      for (const name of [`pre${word}`, word, `post${word}`]) {
        const script = scripts[name];
        if (found.has(name) || typeof script !== "string") continue;
        found.set(name, script);
        visit(script);
      }
    }
  };
  if (commands.some((command) => /\b(?:npm|npx|pnpm|yarn|bun|node)\b/u.test(command)))
    commands.forEach(visit);
  return [...found.values()];
};

const allPassed = (results: ReadonlyArray<GoalCheckResult>) =>
  results.length > 0 && results.every(({ status }) => status === "passed");

/** Without a commit a project failed as it was. */
const signatureOf = ({ before, after }: PlanAppResult) =>
  failureSignature(after.length === 0 ? before : after);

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

  const runChecks = Effect.fnUntraced(function* (
    cwd: string,
    app: PlanApp,
    restore: Effect.Effect<void, PlanGitError>,
  ) {
    const variables = checkEnvironment(environment, app.env);
    const results: Array<GoalCheckResult> = [];
    for (const command of [...(app.prepare === undefined ? [] : [app.prepare]), ...app.checks]) {
      // What the copy or a command before this one wrote into the commit's files is not in it.
      yield* restore;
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

  /** Ends a command as soon as its run was stopped, and then has no answer. */
  const unlessStopped = <A, E, R>(runId: string, effect: Effect.Effect<A, E, R>) =>
    Effect.raceFirst(
      effect,
      Effect.scoped(
        Effect.gen(function* () {
          const changes = yield* PubSub.subscribe(store.changed);
          while (yield* store.isOpen(runId)) yield* PubSub.take(changes);
          return undefined;
        }),
      ),
    );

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
          : unfinished(result, error.problem === "moved" ? "moved" : "git", error.detail),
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
      const { body, app, run } = found;
      const folder = yield* git.folderOf(ProjectId.make(project), app.folder);
      const base = found.result.base ?? (yield* git.commitOf(folder, "HEAD"));
      if (base === "") {
        yield* store.saveResult(
          runId,
          unfinished(found.result, "git", "The project has no commit to start from."),
        );
        return { start: null } satisfies Prepared;
      }
      // The library was there when the run started. Without it nothing is wrong with this project.
      const libraryFolder = yield* git
        .folderOf(body.when.project, body.when.folder)
        .pipe(
          Effect.mapError((error) => new PlanGitError({ problem: "git", detail: error.detail })),
        );
      const from = found.result.from ?? run.from;
      const history =
        (yield* git.commitOf(libraryFolder, from)) === ""
          ? "gone"
          : (yield* git.isBasedOn(libraryFolder, from, run.to))
            ? "before"
            : "beside";
      const started: PlanAppResult = { ...found.result, status: "checking-before", base };
      yield* store.saveResult(runId, started);
      const before = yield* unlessStopped(
        runId,
        git.inCleanCopy(folder, base, `${runId}/${project}-before`, (cwd, restore) =>
          runChecks(cwd, app, restore),
        ),
      );
      if (before === undefined) return { start: null } satisfies Prepared;
      yield* store.saveResult(runId, { ...started, status: "working", before });
      return {
        start: {
          base,
          brief: appPrompt({
            plan: body,
            app,
            libraryFolder,
            from,
            history,
            earlier: found.result.earlier,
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
    const { prefix } = yield* git.placeOf(folder);
    const manifest = `${prefix}package.json`;
    const behind = [
      ...scriptsBehind(commands, yield* git.fileAt(folder, from, manifest)),
      ...scriptsBehind(commands, yield* git.fileAt(folder, to, manifest)),
    ];
    const checks = [...commands, ...behind].map((command): GoalCheck => ({
      type: "command",
      command,
    }));
    // A command names files from the project's folder, Git from the repository's.
    const inProject = new Map(
      files.map((file) => [file.startsWith(prefix) ? file.slice(prefix.length) : file, file]),
    );
    const suspects = new Set(
      editedTestFiles(
        [...inProject.keys()],
        checks,
        new Set(
          [...added].map((file) => (file.startsWith(prefix) ? file.slice(prefix.length) : file)),
        ),
      ),
    );
    const differsIn = (file: string, part: (text: string) => string) =>
      Effect.zipWith(
        git.fileAt(folder, from, file),
        git.fileAt(folder, to, file),
        (before, after) => part(before) !== part(after),
      );
    const tests = yield* Effect.filter(
      [...inProject].flatMap(([name, file]) =>
        suspects.has(name) || PYPROJECT.test(name) ? [file] : [],
      ),
      (file) =>
        PACKAGE_JSON.test(file)
          ? differsIn(file, checksIn)
          : PYPROJECT.test(file)
            ? differsIn(file, toolSettings)
            : Effect.succeed(true),
    );
    return { tests, files: files.length };
  });

  /** Runs the checks on what the project gets with the commit of a result, in a clean copy. */
  const judge = Effect.fnUntraced(function* (
    runId: string,
    folder: string,
    app: PlanApp,
    result: PlanAppResult & { readonly commit: string },
    base: string,
    commit: string = result.commit,
  ) {
    const { tests, files } = yield* changedChecks(folder, app, base, commit);
    const checking: PlanAppResult = { ...result, status: "checking", files, changedTests: tests };
    yield* store.saveResult(runId, checking);
    const after = yield* unlessStopped(
      runId,
      git.inCleanCopy(folder, commit, `${runId}/${app.project}-after`, (cwd, restore) =>
        runChecks(cwd, app, restore),
      ),
    );
    if (after === undefined) return;
    yield* store.saveResult(runId, {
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
      const folder = yield* git.folderOf(ProjectId.make(project), app.folder);
      const base = result.base!;
      const copy = threadId === null ? null : yield* copyOf(threadId);
      if (copy === null) return yield* save(unfinished(result, "no-commit", report.summary));
      const head = yield* git.commitOf(copy, "HEAD");
      // What the person would add is the copy as it is, so it must be what was checked.
      if (!(yield* git.isUntouched(copy))) {
        return yield* save(unfinished(result, "uncommitted", report.summary));
      }
      if (report.outcome === "nothing-to-do" || report.commit === null || head === base) {
        if (head !== base) return yield* save(unfinished(result, "unnamed-commit", report.summary));
        if (report.outcome === "done") {
          return yield* save(unfinished(result, "no-commit", report.summary));
        }
        const { earlier } = result;
        if (
          earlier !== undefined &&
          (yield* git.commitOf(folder, earlier)) !== "" &&
          !(yield* git.contains(folder, earlier))
        ) {
          // The agent had nothing to add to it, so it is what the person still has to add.
          const maker = yield* store.threadOf(found.row.plan_id, app.project, earlier);
          const open = { ...result, threadId: maker ?? threadId };
          // The project can have moved on since, so the checks see both together.
          const joined = yield* git.joined(folder, base, earlier);
          if (joined === "") return yield* save(unfinished(open, "not-based", report.summary));
          const shown = { ...open, detail: report.summary, commit: earlier };
          return yield* judge(runId, folder, app, shown, base, joined);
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
      yield* judge(runId, folder, app, { ...result, detail: report.summary, commit }, base);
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
    yield* store.endRun(runId, reason);
    if (found.row.kind !== "run") return;
    for (const app of found.run.apps) {
      if (app.status !== "failed") continue;
      const last = yield* store.resultBefore(found.row, app.project);
      if (last?.status === "failed" && signatureOf(last) === signatureOf(app)) {
        return yield* store.pause(found.row.plan_id, Number(found.row.approval_id));
      }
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
