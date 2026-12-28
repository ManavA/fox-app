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

export function deriveRecordedTurnProofs(
  summaries: ProofSummaries,
  items: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
  onlyRunId?: RunId,
): ReadonlyMap<RunId, TurnProof> {
  const partialRuns = new Set<RunId>();
  for (const { visibility, item } of items) {
    if (visibility === "local" && item.deferredWork !== undefined && item.runId !== null) {
      partialRuns.add(item.runId);
    }
  }
  return deriveTurnProofs(summaries, recordedTurnCommands(items), { onlyRunId, partialRuns });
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
      result: checks.some((check) => check.exitCode !== 0)
        ? "failed"
        : partialRuns?.has(summary.runId) === true
          ? "incomplete"
          : checks.length > 0
            ? "passed"
            : "none",
      totals: { files: totals.count, additions: totals.additions, deletions: totals.deletions },
      files,
      visual: files.some(({ path }) => isVisualFile(path)),
      assistantMessageId: summary.assistantMessageId,
    });
  }
  return proofs;
}
