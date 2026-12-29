import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  isListedThreadLineage,
  type OrchestrationV2Checkpoint,
  type OrchestrationV2CheckpointScope,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { scrubPersonalText } from "@t3tools/shared/telemetryScrub";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import type { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import * as ProcessRunner from "../processRunner.ts";
import { recordedReplayCheck } from "./improvementChecks.ts";
import { isCorrection } from "./improvementEvidence.ts";
import { examGit, examTestPath, protectedPath, safePath } from "./improvementExam.ts";
import { trialCommand } from "./improvementSandbox.ts";
import { resolveTrialBase, type makeImprovementWorktrees } from "./improvementWorktree.ts";
import type { makeTrialTools } from "./trialTools.ts";

/** Why a chat gives no task to test on. */
export type CaseGap =
  | "no-run"
  | "continued"
  | "message"
  | "personal"
  | "no-check"
  | "never-passed"
  | "not-saved"
  | "files-gone"
  | "subfolder"
  | "no-change"
  | "packages"
  | "not-reproduced"
  | "duplicate";

/** A task from the first message of a chat, before Fox has proved it. */
export interface ChatCase {
  readonly id: string;
  readonly kind: "failed" | "worked";
  readonly root: string;
  readonly start: string;
  readonly end: string;
  readonly checks: ReadonlyArray<string>;
  readonly prompt: string;
  readonly finishedAt: number;
}

/** A proved task: its checks fail on the start and pass with the later work of the chat. */
export interface TrialCase extends ChatCase {
  readonly tree: string;
  readonly startCommit: string;
  readonly endCommit: string;
  readonly hidden: boolean;
}

interface ChatRecords {
  readonly runs: ReadonlyArray<OrchestrationV2Run>;
  readonly checkpointScopes: ReadonlyArray<OrchestrationV2CheckpointScope>;
  readonly checkpoints: ReadonlyArray<OrchestrationV2Checkpoint>;
  readonly turnItems: ReadonlyArray<OrchestrationV2TurnItem>;
}

const MAX_CHATS = 200;
const CHECK_TIMEOUT = "60 seconds";
const MAX_FILES = 200;

/** The same task stays held out in every round. */
export const isHeldOut = (id: string) =>
  [...id].reduce((hash, char) => (Math.imul(hash, 31) + char.charCodeAt(0)) | 0, 0) % 3 === 0;

export function chatCase(records: ChatRecords): ChatCase | CaseGap {
  const runs = records.runs.toSorted((a, b) => a.ordinal - b.ordinal);
  const first = runs[0];
  if (!first) return "no-run";
  const messages = records.turnItems
    .filter((item) => item.type === "user_message")
    .toSorted((a, b) => a.ordinal - b.ordinal);
  const user = messages[0];
  // Imported messages have no run, so the first run answers a message that needs them. A schedule or
  // another agent writes a whole task when it starts a chat, so those count.
  if (user?.messageId !== first.userMessageId) return "continued";
  if (user.attachments.length > 0 || !user.text.trim() || user.text.length > 4_000) {
    return "message";
  }
  if (scrubPersonalText(user.text) !== user.text) return "personal";

  // Tracked folders have scopes of their own under the root scope.
  const roots = new Map(
    records.checkpointScopes
      .filter(({ parentScopeId }) => parentScopeId === null)
      .map((scope) => [scope.id, scope]),
  );
  const start = records.checkpoints.find(
    (item) =>
      item.ordinalWithinScope === first.ordinal - 1 && roots.has(item.scopeId) && usable(item),
  );
  const scope = start && roots.get(start.scopeId);
  if (!start || !scope) return "not-saved";

  const byRun = Map.groupBy(records.turnItems, ({ runId }) => runId);
  const checksOf = (run: OrchestrationV2Run) => {
    const results = new Map<string, boolean>();
    for (const item of byRun.get(run.id) ?? []) {
      if (
        item.type !== "command_execution" ||
        item.cwd !== scope.cwd ||
        item.exitCode === undefined ||
        item.toolNonExecutionKind !== undefined ||
        item.deferredWork !== undefined ||
        item.completedAt === null
      ) {
        continue;
      }
      const check = recordedReplayCheck(item.input);
      if (check !== undefined) results.set(check, item.exitCode === 0);
    }
    return results;
  };
  const firstChecks = checksOf(first);
  const corrected = first.status === "rolled_back" || messages.slice(1, 2).some(isCorrection);
  const ends = runs.map((run) => {
    const checks = checksOf(run);
    const checkpoint = records.checkpoints.find(({ id }) => id === run.checkpointId);
    return {
      run,
      checks,
      checkpoint,
      good:
        run.status === "completed" &&
        checks.size > 0 &&
        [...checks.values()].every(Boolean) &&
        checkpoint !== undefined &&
        checkpoint.scopeId === scope.id &&
        usable(checkpoint),
    };
  });
  if (ends.every(({ checks }) => checks.size === 0)) return "no-check";
  const steered = messages[1]?.runId === first.id;
  const end = ends.find(({ good }, index) => good && (index > 0 || !corrected || steered));
  if (!end?.checkpoint || end.run.completedAt === null) return "never-passed";
  const failed = corrected || [...firstChecks.values()].includes(false);
  if (end.run !== first && !failed) return "no-check";
  return {
    id: first.id,
    kind: failed ? "failed" : "worked",
    root: scope.cwd,
    start: start.ref,
    end: end.checkpoint.ref,
    checks: [...end.checks.keys()].toSorted().slice(0, 4),
    prompt: user.text.trim(),
    finishedAt: DateTime.toEpochMillis(end.run.completedAt),
  };
}

const usable = (checkpoint: OrchestrationV2Checkpoint) =>
  checkpoint.status === "ready" && !checkpoint.conversationOnly;

/** Reads the first message of each chat in a project, newest chats first. */
export const readChatCases = Effect.fn("SkillImprovement.chatCases")(function* (
  store: ProjectionStoreV2["Service"],
  project: ProjectId,
  workspaceRoot: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const threads = [
    ...(yield* store.listActiveThreads(project)),
    ...(yield* store.listActiveThreads(project, false, undefined, true)),
  ].slice(0, MAX_CHATS);
  const found = yield* Effect.forEach(threads, ({ id }) =>
    Effect.gen(function* () {
      const records = yield* store.getThreadRecords(id, [
        "runs",
        "checkpointScopes",
        "checkpoints",
      ]);
      const { lineage, delegatedFrom } = records.thread;
      // These work inside another chat or run, in files that others change at the same time.
      if (!isListedThreadLineage(lineage) || delegatedFrom != null) return;
      if (lineage.relationshipToParent !== null) return "continued" as const;
      const { turnItems } = yield* store.getThreadRecords(id, ["turnItems"], {
        turnItemTypes: ["user_message", "command_execution"],
      });
      const found = chatCase({ ...records, turnItems });
      if (typeof found === "string") return found;
      // A deleted worktree leaves its checkpoints in the repository of the project.
      const exists = yield* fs.exists(found.root).pipe(Effect.orElseSucceed(() => false));
      return exists ? found : { ...found, root: workspaceRoot };
    }),
  );
  return found.filter((item) => item !== undefined);
});

const words = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
function nearlySame(a: string, b: string) {
  const left = words(a);
  const right = words(b);
  const shared = left.intersection(right).size;
  return shared >= 0.9 * (left.size + right.size - shared);
}

const configPath =
  /(?:^|\/)(?:package(?:-lock)?\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|[^/]+\.lockb?|[tj]sconfig[^/]*\.json|Makefile)$/u;
const packageScripts = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ scripts: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)) }),
  ),
);

export const makeTrialCases = Effect.fn("SkillImprovement.trialCases")(function* (
  platform: "linux" | "darwin",
  worktrees: Effect.Success<ReturnType<typeof makeImprovementWorktrees>>,
  tools: Effect.Success<ReturnType<typeof makeTrialTools>>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const runner = yield* ProcessRunner.ProcessRunner;
  const home = yield* HostProcess.HomeDirectory;
  const realHome = yield* fs.realPath(home).pipe(Effect.orElseSucceed(() => home));

  const scriptsOf = Effect.fnUntraced(function* (cwd: string) {
    const manifest = packageScripts(
      yield* fs.readFileString(path.join(cwd, "package.json")).pipe(Effect.orElseSucceed(() => "")),
    );
    return manifest._tag === "Some" ? (manifest.value.scripts ?? {}) : {};
  });

  /** Tests, configuration and the files that package scripts start decide the result. */
  const judgeFiles = Effect.fnUntraced(function* (cwd: string, checks: readonly string[]) {
    const started = new Set(
      Object.values(yield* scriptsOf(cwd)).flatMap((script) =>
        script.split(/[\s"'=;&|()]+/u).map((part) => path.normalize(part || ".")),
      ),
    );
    const isTest = (file: string) =>
      checks.includes(file) || examTestPath.test(file) || protectedPath.test(file);
    return {
      isTest,
      isSource: (file: string) =>
        safePath.test(file) &&
        !file.split("/").some((part) => part.startsWith(".") || part === "node_modules") &&
        !isTest(file) &&
        !configPath.test(file) &&
        !started.has(file),
    };
  });

  /** Copies plain files between two checkouts. Refuses links, so nothing leaves the checkout. */
  const carry = Effect.fnUntraced(function* (from: string, to: string, files: readonly string[]) {
    for (const file of files) {
      const source = path.join(from, file);
      const target = path.join(to, file);
      const parent = path.dirname(target);
      yield* fs.makeDirectory(parent, { recursive: true });
      if ((yield* fs.realPath(parent)) !== parent) return false;
      yield* fs.remove(target, { force: true });
      if (!(yield* fs.exists(source))) continue;
      if ((yield* fs.realPath(source)) !== source) return false;
      if ((yield* fs.stat(source)).type !== "File") return false;
      yield* fs.copyFile(source, target);
    }
    return true;
  });

  const runCheck = Effect.fn("SkillImprovement.runCheck")(function* (
    root: string,
    cwd: string,
    checks: readonly string[],
  ) {
    const node = yield* tools.node;
    const dependencies = yield* tools.dependencies(root, cwd);
    if (!node || !dependencies) return;
    const temp = yield* fs.makeTempDirectoryScoped().pipe(Effect.flatMap(fs.realPath));
    const scripts = yield* scriptsOf(cwd);
    return Effect.gen(function* () {
      let outcome: "passed" | "failed" = "passed";
      for (const check of checks) {
        const script = check.startsWith("npm:") ? check.slice(4) : undefined;
        if (script !== undefined && !Object.hasOwn(scripts, script)) return "unavailable" as const;
        const result = yield* runner
          .run({
            ...trialCommand(
              platform,
              {
                kind: "judge",
                cwd,
                home: realHome,
                temp,
                writable: true,
                tools: node,
                dependencies,
              },
              script === undefined
                ? ["node", "--test", "--test-reporter=tap", "--", check]
                : ["npm", "--ignore-scripts", "run", script],
            ),
            cwd,
            timeout: CHECK_TIMEOUT,
            maxOutputBytes: 1_048_576,
            outputMode: "truncate",
          })
          .pipe(Effect.option);
        if (result._tag === "None" || result.value.code === null) return "unavailable" as const;
        const { code, stdout } = result.value;
        // Each npm version announces a script in its own way. The shell answers 127 for a missing tool.
        const ran =
          script === undefined
            ? /^# tests [1-9]\d*$/mu.test(stdout) && (code !== 0 || /^# pass [1-9]/mu.test(stdout))
            : code !== 127;
        if (!ran) return "unavailable" as const;
        if (code !== 0) outcome = "failed";
      }
      return outcome;
    });
  });

  const changes = Effect.fnUntraced(function* (root: string, start: string, end: string) {
    const diff = yield* examGit(runner, platform, root, [
      "diff",
      "--name-only",
      "--no-renames",
      "-z",
      start,
      end,
      "--",
    ]);
    return diff?.split("\0").filter(Boolean);
  });

  /** A clean checkout of the start with the tests of the end and the given source files. */
  const withJudge = <A, E, R>(
    task: Pick<TrialCase, "root" | "startCommit" | "checks">,
    end: string,
    tests: readonly string[],
    source: { readonly from: string; readonly files: readonly string[] },
    work: (check: Effect.Effect<"passed" | "failed" | "unavailable">) => Effect.Effect<A, E, R>,
  ) =>
    worktrees.checkout(task.root, task.startCommit, (cwd) =>
      Effect.gen(function* () {
        if (!(yield* carry(source.from, cwd, source.files))) return;
        if (!(yield* carry(end, cwd, tests))) return;
        const check = yield* runCheck(task.root, cwd, task.checks);
        return check && (yield* work(check));
      }),
    );

  /**
   * Shows without a model that the task can tell good work from none: three times, the checks fail
   * on the start and pass with the chat's own work. Only what an agent may change is carried over.
   */
  const prove = Effect.fn("SkillImprovement.prove")(
    function* (task: ChatCase, known: readonly TrialCase[] = []) {
      const { root } = task;
      const prefix = yield* examGit(runner, platform, root, ["rev-parse", "--show-prefix"]);
      // Its checks run in a subfolder, where a trial cannot run them yet.
      if (prefix === undefined) return "files-gone";
      if (prefix.trim() !== "") return "subfolder";
      const startCommit = yield* resolveTrialBase(runner, root, task.start);
      const endCommit = yield* resolveTrialBase(runner, root, task.end);
      const tree = yield* resolveTrialBase(runner, root, task.start, "tree");
      if (!startCommit || !endCommit || !tree) return "files-gone";
      if (known.some((other) => other.tree === tree && nearlySame(other.prompt, task.prompt))) {
        return "duplicate";
      }
      const changed = yield* changes(root, startCommit, endCommit);
      if (!changed || changed.length > MAX_FILES) return "no-change";
      const proved = { ...task, startCommit, endCommit, tree, hidden: isHeldOut(task.id) };
      return yield* worktrees.checkout(root, endCommit, (end) =>
        Effect.gen(function* () {
          const { isTest, isSource } = yield* judgeFiles(end, task.checks);
          const tests = changed.filter(isTest);
          const sources = changed.filter(isSource);
          if (sources.length === 0) return "no-change";
          const works = yield* withJudge(
            proved,
            end,
            tests,
            { from: end, files: sources },
            (after) =>
              withJudge(proved, end, tests, { from: end, files: [] }, (before) =>
                Effect.gen(function* () {
                  for (let repetition = 0; repetition < 3; repetition++) {
                    if ((yield* after) !== "passed" || (yield* before) !== "failed") return false;
                  }
                  return true;
                }),
              ),
          );
          if (works === undefined) return "packages";
          return works ? proved : "not-reproduced";
        }),
      );
    },
    Effect.orElseSucceed((): TrialCase | CaseGap => "files-gone"),
  );

  /** Lets an agent do the task, then judges only its source changes in a second checkout. */
  const play = Effect.fn("SkillImprovement.playCase")(
    function* <E, R>(task: TrialCase, agent: (cwd: string) => Effect.Effect<boolean, E, R>) {
      const changed = yield* changes(task.root, task.startCommit, task.endCommit);
      if (!changed) return "unavailable";
      return yield* worktrees.checkout(task.root, task.startCommit, (cwd) =>
        Effect.gen(function* () {
          const { isTest, isSource } = yield* judgeFiles(cwd, task.checks);
          if (!(yield* agent(cwd))) return "unavailable";
          const status = yield* examGit(runner, platform, cwd, [
            "status",
            "--porcelain=v1",
            "--untracked-files=all",
            "--no-renames",
            "-z",
            "--",
            ".",
            ":(exclude,glob)**/node_modules/**",
          ]);
          if (status === undefined) return "unavailable";
          const files = status
            .split("\0")
            .map((item) => item.slice(3))
            .filter((file) => file && isSource(file));
          return yield* worktrees.checkout(task.root, task.endCommit, (end) =>
            withJudge(task, end, changed.filter(isTest), { from: cwd, files }, (check) => check),
          );
        }),
      );
    },
    Effect.map((result) => result ?? ("unavailable" as const)),
    Effect.orElseSucceed(() => "unavailable" as const),
  );

  return { prove, play };
});
