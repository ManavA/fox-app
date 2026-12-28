import {
  isAbsolutePath,
  isSameOrInsideProjectPath,
  resolveWorkspaceFilePath,
} from "@t3tools/shared/path";
import type { MessageId, RunId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import type { ThreadCheckpointSummary } from "./threadCheckpoints.ts";
import { repositoryFilePath, turnChanges } from "./threadRepositories.ts";

export type CheckKind = "tests" | "types" | "lint" | "build" | "checks";
export type ProofResult = "passed" | "failed" | "none" | "incomplete" | "beforeChange";
export interface RecordedCheck {
  readonly id: string;
  readonly kind: CheckKind | null;
  readonly result: Exclude<ProofResult, "none">;
  readonly command: string;
  readonly exitCode: number;
}
export interface ProofFile {
  readonly path: string;
  readonly additions: number;
  readonly deletions: number;
}
export interface TurnProof {
  readonly result: ProofResult;
  readonly checks: ReadonlyArray<RecordedCheck>;
  readonly totals: {
    readonly files: number;
    readonly additions: number;
    readonly deletions: number;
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
}

export const READY_TEST_COMMAND = "fox tests diff --run";

function commandLine(command: string): string {
  const trimmed = command.trim();
  const shell = /^(?:\S+\/)?(?:ba|da|z|k)?sh\s+-[a-z]*c\s+(['"])([\s\S]*)\1$/.exec(trimmed);
  return shell?.[2] ?? trimmed;
}

const leadingCd = /^cd\s+(?:"[^"]+"|'[^']+'|[^\s;&|]+)\s*&&\s*/;

export function recordedCheckKind(command: string): CheckKind | null {
  const line = commandLine(command).replace(leadingCd, "");
  // A compound command's single exit code cannot establish the outcome of its checks.
  if (/[;&|\n`<>]|\$\(/.test(line)) return null;
  if (
    /\s["']?(?:--(?:help|version|showConfig|listTests|list|collect-?only|co|print-config|dry-run|if-present)|-[hV])["']?(?:\s|=|$)/i.test(
      line,
    )
  )
    return null;
  const invocation = line
    .replace(/^(?:(?:npx|bunx|pnpm exec|yarn exec)\s+(?:--\s+)?)/, "")
    .replace(/^(?:\S+\/)(?=\w)/, "");
  const [program, action, next, ...args] = invocation.split(/\s+/);
  if (program === undefined) return null;
  if (program === "playwright") return action === "test" ? "tests" : null;
  if (
    program === "vitest" &&
    (action === "list" || action === "init" || (action === "related" && next === undefined))
  )
    return null;
  if (/^(vitest|jest|pytest|tap|mocha|rspec)$/.test(program)) return "tests";
  if (/^(tsc|tsgo|mypy|pyright)$/.test(program)) return "types";
  if (/^(eslint|oxlint|clippy|shellcheck)$/.test(program)) return "lint";
  if (program === "fox") {
    return action === "tests" && [next, ...args].includes("--run") ? "tests" : null;
  }
  if (program === "swift") return action === "test" ? "tests" : action === "build" ? "build" : null;
  if (program === "go" || program === "cargo") {
    if (action === "test") return "tests";
    if (action === "check") return "types";
    if (action === "clippy" || action === "vet") return "lint";
    return action === "build" ? "build" : null;
  }
  if (program === "node" && action === "--test") return "tests";
  if (!/^(npm|pnpm|yarn|bun|vp|vpr|make|just)$/.test(program)) return null;
  if (
    program === "make" &&
    /\s["']?(?:--(?:just-print|recon|question|touch)|-[^-\s]*[nqt][^-\s]*)["']?(?:\s|=|$)/.test(
      invocation,
    )
  )
    return null;
  const task = (action === "run" ? next : action)?.toLowerCase();
  if (task === undefined) return null;
  if (/^tests?(?::|$)/.test(task)) return "tests";
  if (
    /^(type[-:]?check|check[:_-]types)(?::|$)/.test(task) ||
    (program === "vp" && action === "check")
  ) {
    return "types";
  }
  if (/^lint(?::|$)/.test(task)) return "lint";
  if (/^build(?::|$)/.test(task)) return "build";
  return /^check(?::|$)/.test(task) ? "checks" : null;
}

function recordedTurnCommands(
  items: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
): TurnCommand[] {
  return items.flatMap(({ visibility, item }) =>
    visibility === "local" &&
    item.type === "command_execution" &&
    item.toolNonExecutionKind === undefined &&
    item.runId !== null &&
    item.completedAt !== null
      ? [
          {
            id: item.id,
            runId: item.runId,
            command: item.input,
            ...(item.exitCode === undefined ? {} : { exitCode: item.exitCode }),
            completedAt: DateTime.formatIso(item.completedAt),
            ...(item.startedAt === null ? {} : { startedAt: DateTime.formatIso(item.startedAt) }),
            ...(item.cwd === undefined ? {} : { cwd: item.cwd }),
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
    const lastChange = rows.reduce((latest, { item }) => {
      if (item.type !== "file_change" || item.toolNonExecutionKind !== undefined) return latest;
      const at = item.completedAt ?? item.startedAt;
      return at === null ? latest : Math.max(latest, DateTime.toEpochMillis(at));
    }, -Infinity);
    const proof = deriveTurnProofs([summary], recordedTurnCommands(rows), {
      partialRuns,
      lastChange,
    }).get(runId);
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

function commandRunsInsideCheckout(command: string, cwd: string, checkout: string): boolean {
  const inside = (path: string) =>
    !/(?:^|[/\\])\.\.(?:[/\\]|$)/.test(path) &&
    isSameOrInsideProjectPath(checkout, resolveWorkspaceFilePath(path, cwd));
  if (!isAbsolutePath(cwd) || !inside(cwd)) return false;
  const line = commandLine(command);
  if (leadingCd.test(line) || /[$~]/.test(line)) return false;

  // The executable may be installed outside the checkout. Paths after it select inputs.
  const args = line.match(/(?:[^\s"']|"[^"]*"|'[^']*')+/g)?.slice(1) ?? [];
  return args.every((arg) => {
    const value = arg.replace(/["']/g, "").replace(/^[^=]*=/, "");
    const path = value.replace(/^-[PCcp](?=\.\.$|\.{1,2}[/\\]|[/\\]|[a-zA-Z]:)/, "");
    return (!path.includes("/") && !path.includes("\\") && path !== "..") || inside(path);
  });
}

export function deriveTurnProofs(
  summaries: ProofSummaries,
  commands: ReadonlyArray<TurnCommand>,
  {
    onlyRunId,
    partialRuns,
    lastChange = -Infinity,
  }: {
    readonly onlyRunId?: RunId | undefined;
    readonly partialRuns?: ReadonlySet<RunId>;
    readonly lastChange?: number;
  } = {},
): ReadonlyMap<RunId, TurnProof> {
  const summariesByRun = new Map(summaries.map((summary) => [summary.runId, summary]));
  const commandsByRun = new Map<RunId, RecordedCheck[]>();
  const unreportedExits = new Set<RunId>();
  for (const { id, runId, command, exitCode, startedAt, completedAt, cwd } of commands) {
    if (onlyRunId !== undefined && runId !== onlyRunId) continue;
    const summary = summariesByRun.get(runId);
    if (
      summary === undefined ||
      (completedAt !== undefined && Date.parse(completedAt) > Date.parse(summary.completedAt))
    )
      continue;
    if (exitCode === undefined) {
      unreportedExits.add(runId);
      continue;
    }
    const kind = recordedCheckKind(command);
    const started = startedAt === undefined ? NaN : Date.parse(startedAt);
    const sharedChange = summary.sharedCheckoutChangedAt;
    const verified =
      kind !== null &&
      cwd !== undefined &&
      summary.checkout !== undefined &&
      commandRunsInsideCheckout(command, cwd, summary.checkout) &&
      Number.isFinite(started) &&
      partialRuns?.has(runId) !== true &&
      (sharedChange === undefined || started > Date.parse(sharedChange));
    const result = !verified
      ? "incomplete"
      : started <= lastChange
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
    const files = [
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
    const checks = commandsByRun.get(summary.runId) ?? [];
    const result = checks.some((check) => check.result === "failed")
      ? "failed"
      : checks.some((check) => check.result === "passed")
        ? "passed"
        : checks.some((check) => check.result === "beforeChange")
          ? "beforeChange"
          : checks.length > 0 ||
              unreportedExits.has(summary.runId) ||
              partialRuns?.has(summary.runId) === true
            ? "incomplete"
            : "none";
    proofs.set(summary.runId, {
      checks,
      result,
      totals: { files: totals.count, additions: totals.additions, deletions: totals.deletions },
      files,
      visual: files.some(({ path }) => isVisualFile(path)),
      assistantMessageId: summary.assistantMessageId,
    });
  }
  return proofs;
}
