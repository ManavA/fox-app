import {
  commandLine,
  commandRunsInsideCheckout,
  isCompoundCheck,
  isKnownNonCheck,
  canChangeCheckout,
  recordedCheckBeforeHeredocWrite,
  recordedCheckKind,
  recordedHeredocWrite,
  recordedCheckKinds,
  nodeTestSummary,
  type CheckKind,
} from "@t3tools/shared/recorded-checks";
export { recordedCheckKind, type CheckKind } from "@t3tools/shared/recorded-checks";
import {
  isAbsolutePath,
  normalizeProjectPathForComparison,
  resolveWorkspaceFilePath,
  workspaceRelativeFilePath,
} from "@t3tools/shared/path";
import type { MessageId, RunId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import type { ThreadCheckpointSummary } from "./threadCheckpoints.ts";
import { repositoryFilePath, turnChanges } from "./threadRepositories.ts";

export type ProofResult = "passed" | "failed" | "none" | "incomplete" | "beforeChange";
export interface RecordedCheck {
  readonly id: string;
  readonly kind: CheckKind | null;
  readonly result: Exclude<ProofResult, "none">;
  readonly command: string;
  /** Null for a check that has none, like a page. */
  readonly exitCode: number | null;
}
export interface ProofFile {
  readonly path: string;
  readonly additions: number | null;
  readonly deletions: number | null;
}
export interface TurnProof {
  readonly result: ProofResult;
  readonly checks: ReadonlyArray<RecordedCheck>;
  readonly totals: {
    readonly files: number;
    readonly additions: number | null;
    readonly deletions: number | null;
  };
  readonly files: ReadonlyArray<ProofFile>;
  readonly visual: boolean;
  readonly assistantMessageId: MessageId | null;
}

interface TurnCommand {
  readonly id: string;
  readonly runId: RunId;
  readonly command: string;
  readonly exitCode?: number;
  readonly completedAt?: string;
  readonly startedAt?: string;
  readonly cwd?: string;
  readonly output?: string;
}

export const READY_TEST_COMMAND = "fox tests diff --run";

function recordedTurnCommands(
  items: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
): TurnCommand[] {
  return items.flatMap(({ visibility, item }) =>
    visibility === "local" &&
    item.type === "command_execution" &&
    item.toolNonExecutionKind === undefined &&
    item.runId !== null
      ? [
          {
            id: item.id,
            runId: item.runId,
            command: item.input,
            ...(item.completedAt === null
              ? {}
              : {
                  completedAt: DateTime.formatIso(item.completedAt),
                  ...(item.exitCode === undefined ? {} : { exitCode: item.exitCode }),
                }),
            ...(item.startedAt === null ? {} : { startedAt: DateTime.formatIso(item.startedAt) }),
            ...(item.cwd === undefined ? {} : { cwd: item.cwd }),
            ...(item.output === undefined ? {} : { output: item.output }),
          },
        ]
      : [],
  );
}

const isVisualFile = (path: string) =>
  /\.(?:tsx|jsx|svelte|vue|astro|html?|css|scss|sass|less|svg|png|jpe?g|webp|gif|avif)$/i.test(
    path,
  ) && !/(?:^|\/)(?:__tests__|fixtures)\/|\.(?:test|spec|stories)\./i.test(path);

type ProofSummaries = ReadonlyArray<
  Pick<
    ThreadCheckpointSummary,
    | "runId"
    | "files"
    | "filesTotal"
    | "repositories"
    | "status"
    | "assistantMessageId"
    | "completedAt"
    | "checkout"
    | "sharedCheckoutChangedAt"
  >
>;

type LineCounts = Pick<ProofFile, "additions" | "deletions">;
const unknownCounts: LineCounts = { additions: null, deletions: null };

function attributedFiles(
  rows: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
  checkout: string,
  through: number,
): ReadonlyMap<string, LineCounts> {
  const paths = new Map<string, LineCounts>();
  const add = (path: string, cwd: string, counts = unknownCounts) => {
    const absolute = isAbsolutePath(path) ? path : resolveWorkspaceFilePath(path, cwd);
    const relative = workspaceRelativeFilePath(absolute, checkout);
    if (relative === null) return;
    const key = normalizeProjectPathForComparison(relative);
    paths.set(key, paths.has(key) ? unknownCounts : counts);
  };
  for (const { item } of rows) {
    if (
      item.status !== "completed" ||
      item.toolNonExecutionKind !== undefined ||
      item.completedAt === null ||
      DateTime.toEpochMillis(item.completedAt) > through
    )
      continue;
    if (item.type === "file_change") {
      for (const change of item.changes ?? [{ path: item.fileName, oldPath: undefined }]) {
        const counts =
          (item.changes?.length ?? 1) === 1 &&
          item.additions !== undefined &&
          item.deletions !== undefined
            ? { additions: item.additions, deletions: item.deletions }
            : unknownCounts;
        add(change.path, checkout, counts);
        if (change.oldPath !== undefined) add(change.oldPath, checkout);
      }
    } else if (item.type === "command_execution" && item.exitCode === 0 && item.cwd !== undefined) {
      const target =
        recordedHeredocWrite(item.input)?.target ??
        /^(?:echo|printf|cat)[^<>|;&\n]*\s>>?\s*([\w./-]+)\s*$/.exec(commandLine(item.input))?.[1];
      if (target !== undefined) add(target, item.cwd);
    }
  }
  return paths;
}

const settledProofs = new WeakMap<
  ProofSummaries[number],
  {
    readonly rows: ReadonlyArray<OrchestrationV2ProjectedTurnItem>;
    readonly proof: TurnProof | undefined;
  }
>();

export function deriveRecordedTurnProofs(
  summaries: ProofSummaries,
  items: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
  onlyRunId?: RunId,
): ReadonlyMap<RunId, TurnProof> {
  const byRun = new Map<RunId, OrchestrationV2ProjectedTurnItem[]>();
  for (const row of items) {
    const { item, visibility } = row;
    if (
      visibility !== "local" ||
      item.runId === null ||
      (onlyRunId !== undefined && item.runId !== onlyRunId) ||
      (item.deferredWork === undefined &&
        item.type !== "command_execution" &&
        item.type !== "file_change")
    )
      continue;
    const group = byRun.get(item.runId);
    if (group === undefined) byRun.set(item.runId, [row]);
    else group.push(row);
  }
  const proofs = new Map<RunId, TurnProof>();
  for (const summary of summaries) {
    const { runId } = summary;
    if (onlyRunId !== undefined && runId !== onlyRunId) continue;
    const rows = byRun.get(runId) ?? [];
    const cached = settledProofs.get(summary);
    if (
      cached !== undefined &&
      cached.rows.length === rows.length &&
      rows.every((row, index) => row.item === cached.rows[index]?.item)
    ) {
      if (cached.proof !== undefined) proofs.set(runId, cached.proof);
      continue;
    }
    const partialRuns = new Set<RunId>();
    if (rows.some(({ item }) => item.deferredWork !== undefined)) partialRuns.add(runId);
    const commands = recordedTurnCommands(rows);
    const lastChange = rows.reduce((latest, { item }) => {
      if (item.type !== "file_change" || item.toolNonExecutionKind !== undefined) return latest;
      const at = item.completedAt ?? item.startedAt;
      return at === null ? latest : Math.max(latest, DateTime.toEpochMillis(at));
    }, -Infinity);
    const proof =
      summary.sharedCheckoutChangedAt === undefined && summary.checkout !== undefined
        ? deriveTurnProofs([summary], commands, {
            partialRuns,
            lastChange,
            attributed: attributedFiles(rows, summary.checkout, Date.parse(summary.completedAt)),
          }).get(runId)
        : undefined;
    settledProofs.set(summary, { rows, proof });
    if (proof !== undefined) proofs.set(runId, proof);
  }
  return proofs;
}

export function createRecordedTurnProofSelector() {
  let previous: ReadonlyMap<RunId, TurnProof> = new Map();
  let lastSummaries: ProofSummaries | undefined;
  let lastItems: ReadonlyArray<OrchestrationV2ProjectedTurnItem> | undefined;
  return (summaries: ProofSummaries, items: ReadonlyArray<OrchestrationV2ProjectedTurnItem>) => {
    if (lastSummaries === summaries && lastItems === items) return previous;
    lastSummaries = summaries;
    lastItems = items;
    const next = deriveRecordedTurnProofs(summaries, items);
    if (
      next.size !== previous.size ||
      [...next].some(([id, proof]) => previous.get(id) !== proof)
    ) {
      previous = next;
    }
    return previous;
  };
}

export function deriveTurnProofs(
  summaries: ProofSummaries,
  commands: ReadonlyArray<TurnCommand>,
  {
    onlyRunId,
    partialRuns,
    lastChange = -Infinity,
    attributed,
  }: {
    readonly onlyRunId?: RunId | undefined;
    readonly partialRuns?: ReadonlySet<RunId>;
    readonly lastChange?: number;
    readonly attributed?: ReadonlyMap<string, LineCounts>;
  } = {},
): ReadonlyMap<RunId, TurnProof> {
  const summariesByRun = new Map(summaries.map((summary) => [summary.runId, summary]));
  const commandsByRun = new Map<RunId, RecordedCheck[]>();
  const unreportedExits = new Set<RunId>();
  const unreportedTests = new Set<RunId>();
  const uncertainRuns = new Set<RunId>();
  const latestWrites = new Map<RunId, { id: string; at: number; previous: number }>();
  for (const { id, runId, command, startedAt, completedAt, cwd } of commands) {
    const summary = summariesByRun.get(runId);
    if (summary === undefined || !canChangeCheckout(command, cwd, summary.checkout)) continue;
    const at = completedAt === undefined ? Infinity : Date.parse(completedAt);
    if (startedAt !== undefined && Date.parse(startedAt) > Date.parse(summary.completedAt))
      continue;
    const latest = latestWrites.get(runId);
    if (latest === undefined || at >= latest.at) {
      latestWrites.set(runId, { id, at, previous: latest?.at ?? -Infinity });
    } else if (at > latest.previous) {
      latest.previous = at;
    }
  }
  for (const { id, runId, command, exitCode, startedAt, completedAt, cwd, output } of commands) {
    if (onlyRunId !== undefined && runId !== onlyRunId) continue;
    const summary = summariesByRun.get(runId);
    if (
      summary === undefined ||
      ((startedAt ?? completedAt) !== undefined &&
        Date.parse((startedAt ?? completedAt)!) > Date.parse(summary.completedAt))
    )
      continue;
    if (exitCode === undefined) {
      if (!isKnownNonCheck(command)) unreportedExits.add(runId);
      if (recordedCheckKinds(command).includes("tests")) unreportedTests.add(runId);
      continue;
    }
    const beforeHeredoc = recordedCheckBeforeHeredocWrite(command);
    const write = recordedHeredocWrite(command);
    const checkCommand = beforeHeredoc ?? write?.check ?? command;
    const noTestsRan =
      exitCode === 5 && /^(?:\S+\/)?fox\s+tests\s+diff\s+--run$/.test(commandLine(checkCommand));
    const nodeResult = nodeTestSummary(checkCommand, output);
    const kind = noTestsRan
      ? null
      : (recordedCheckKind(checkCommand) ?? (nodeResult ? "tests" : null));
    if (kind === null && !noTestsRan && !isKnownNonCheck(command)) uncertainRuns.add(runId);
    const started = startedAt === undefined ? NaN : Date.parse(startedAt);
    const sharedChange = summary.sharedCheckoutChangedAt;
    const verified =
      kind !== null &&
      (exitCode === 0 || (!isCompoundCheck(checkCommand) && !write?.guarded)) &&
      cwd !== undefined &&
      summary.checkout !== undefined &&
      commandRunsInsideCheckout(checkCommand, cwd, summary.checkout) &&
      Number.isFinite(started) &&
      partialRuns?.has(runId) !== true &&
      (sharedChange === undefined || started > Date.parse(sharedChange));
    const latest = latestWrites.get(runId);
    const lastWrite = latest?.id === id ? latest.previous : (latest?.at ?? -Infinity);
    const result =
      nodeResult !== null && verified && (nodeResult === "failed" || exitCode !== 0)
        ? "failed"
        : !verified || nodeResult === "empty"
          ? "incomplete"
          : beforeHeredoc !== undefined || started <= Math.max(lastChange, lastWrite)
            ? "beforeChange"
            : exitCode === 0
              ? "passed"
              : "failed";
    const check: RecordedCheck = { id, kind, command, exitCode, result };
    const existing = commandsByRun.get(runId);
    if (existing === undefined) commandsByRun.set(runId, [check]);
    else existing.push(check);
  }

  const proofs = new Map<RunId, TurnProof>();
  for (const summary of summaries) {
    if ((onlyRunId !== undefined && summary.runId !== onlyRunId) || summary.status === "stale")
      continue;
    const { rootFiles, repositories, totals } = turnChanges(summary);
    if (totals.count === 0) continue;
    const changed = [
      ...rootFiles,
      ...repositories.flatMap((repository) =>
        repository.files.map((file) => ({
          ...file,
          path:
            repository.relativePath === undefined
              ? `${repository.name}/${file.path}`
              : repositoryFilePath(repository.relativePath, file.path),
        })),
      ),
    ];
    const files =
      attributed === undefined
        ? changed
        : changed.flatMap(({ path }) => {
            const counts = attributed.get(normalizeProjectPathForComparison(path));
            return counts === undefined ? [] : [{ path, ...counts }];
          });
    if (files.length === 0) continue;
    const counts =
      attributed === undefined
        ? totals
        : {
            count: files.length,
            additions: files.every((file) => file.additions !== null)
              ? files.reduce((sum, file) => sum + (file.additions ?? 0), 0)
              : null,
            deletions: files.every((file) => file.deletions !== null)
              ? files.reduce((sum, file) => sum + (file.deletions ?? 0), 0)
              : null,
          };
    const checks = commandsByRun.get(summary.runId) ?? [];
    const tests = checks.filter(
      ({ kind, command }) =>
        kind === "tests" || (kind === "checks" && recordedCheckKinds(command).includes("tests")),
    );
    const passedTest = tests.some(({ result }) => result === "passed");
    const unknownTest =
      !passedTest &&
      (unreportedTests.has(summary.runId) || tests.some(({ result }) => result === "incomplete"));
    const staleTest = !passedTest && tests.some(({ result }) => result === "beforeChange");
    const result = checks.some((check) => check.result === "failed")
      ? "failed"
      : unknownTest
        ? "incomplete"
        : staleTest
          ? "beforeChange"
          : checks.some((check) => check.result === "passed")
            ? "passed"
            : checks.some((check) => check.result === "beforeChange")
              ? "beforeChange"
              : checks.some(({ kind }) => kind !== null) ||
                  uncertainRuns.has(summary.runId) ||
                  unreportedExits.has(summary.runId) ||
                  partialRuns?.has(summary.runId) === true
                ? "incomplete"
                : "none";
    proofs.set(summary.runId, {
      checks,
      result,
      totals: { files: counts.count, additions: counts.additions, deletions: counts.deletions },
      files,
      visual: files.some(({ path }) => isVisualFile(path)),
      assistantMessageId: summary.assistantMessageId,
    });
  }
  return proofs;
}
