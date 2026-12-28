import type { MessageId, RunId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import type { ThreadCheckpointSummary } from "./threadCheckpoints.ts";
import { repositoryFilePath, turnChanges } from "./threadRepositories.ts";

export type CheckKind = "tests" | "types" | "lint" | "build" | "checks";
export type ProofResult = "passed" | "failed" | "none" | "incomplete";
export interface RecordedCheck {
  readonly id: string;
  readonly kind: CheckKind;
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
}

export const READY_TEST_COMMAND = "fox tests diff --run";

export function recordedCheckKind(command: string): CheckKind | null {
  const shell = /^(?:\S+\/)?(?:ba|da|z|k)?sh\s+-[a-z]*c\s+(['"])([\s\S]*)\1$/.exec(command.trim());
  const line = (shell?.[2] ?? command.trim()).replace(
    /^cd\s+(?:"[^"]+"|'[^']+'|[^\s;&|]+)\s*&&\s*/,
    "",
  );
  // A compound command's single exit code cannot establish the outcome of its checks.
  if (/[;&|\n`<>]|\$\(/.test(line)) return null;
  if (/\s--if-present(?:\s|=|$)/.test(line)) return null;
  if (
    /\s(?:--(?:help|version|showConfig|listTests|list|collect-only|co|print-config|dry-run)|-[hV])(?:\s|=|$)/i.test(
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
  if (program === "go" || program === "cargo") {
    if (action === "test") return "tests";
    if (action === "check") return "types";
    if (action === "clippy" || action === "vet") return "lint";
    return action === "build" ? "build" : null;
  }
  if (program === "node" && action === "--test") return "tests";
  if (!/^(npm|pnpm|yarn|bun|vp|vpr|make|just)$/.test(program)) return null;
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
    item.completedAt !== null &&
    item.exitCode !== undefined
      ? [
          {
            id: item.id,
            runId: item.runId,
            command: item.input,
            exitCode: item.exitCode,
            completedAt: DateTime.formatIso(item.completedAt),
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
      (item.deferredWork === undefined && item.type !== "command_execution")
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
    const proof = deriveTurnProofs([summary], recordedTurnCommands(rows), { partialRuns }).get(
      runId,
    );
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
  }: {
    readonly onlyRunId?: RunId | undefined;
    readonly partialRuns?: ReadonlySet<RunId>;
  } = {},
): ReadonlyMap<RunId, TurnProof> {
  const commandsByRun = new Map<RunId, Array<RecordedCheck & { readonly completedAt?: string }>>();
  for (const { id, runId, command, exitCode, completedAt } of commands) {
    if ((onlyRunId !== undefined && runId !== onlyRunId) || exitCode === undefined) continue;
    const kind = recordedCheckKind(command);
    if (kind === null) continue;
    const check = {
      id,
      kind,
      command,
      exitCode,
      ...(completedAt === undefined ? {} : { completedAt }),
    };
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
    const checks = (commandsByRun.get(summary.runId) ?? []).filter(
      ({ completedAt }) =>
        completedAt === undefined || Date.parse(completedAt) <= Date.parse(summary.completedAt),
    );
    proofs.set(summary.runId, {
      checks,
      // Recorded commands carry neither the execution checkout nor the tested revision.
      result: checks.length > 0 || partialRuns?.has(summary.runId) === true ? "incomplete" : "none",
      totals: { files: totals.count, additions: totals.additions, deletions: totals.deletions },
      files,
      visual: files.some(({ path }) => isVisualFile(path)),
      assistantMessageId: summary.assistantMessageId,
    });
  }
  return proofs;
}
