import { recordedCheckKind } from "@t3tools/shared/recorded-checks";
import type { ToolGroupAction } from "@t3tools/client-runtime/work-log/presentation";
import type {
  OrchestrationV2ProviderTurn,
  OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { terminalOutputPlainText } from "@t3tools/shared/terminalOutput";
import { msg } from "gt-react";

export function terminalWorkVerb(type: string | undefined, action: ToolGroupAction, name: string) {
  if (type === "command_execution") return msg("Bash");
  if (type === "file_change") return msg("Update");
  if (action === "read") return msg({ context: "verb, terminal tool reading a file" })`Read`;
  if (
    type === "file_search" ||
    action === "search" ||
    action === "code-search" ||
    action === "file-search"
  ) {
    return msg({ context: "verb, terminal tool searching" })`Search`;
  }
  if (type === "web_search") return msg("Search");
  if (/^(?:web[_ ]?)?fetch$/iu.test(name)) return msg("Fetch");
  return name.replace(/^mcp__.+?__/u, "").replaceAll("_", " ");
}

export function terminalOutputPreview(text: string) {
  const lines = text.trimEnd().split("\n");
  return { head: lines.slice(0, 3).join("\n"), hidden: Math.max(0, lines.length - 3) };
}

export function terminalTestOutput(
  head: string,
  text: string,
  command: string,
  counts: { passed: number; failed: number } | null,
) {
  if (recordedCheckKind(command) !== "tests") return null;
  const lines = head.split("\n");
  const plainLines = lines.map((line) => terminalOutputPlainText(line).trim());
  const compactCounts = /^(\d+) passed, (\d+) failed$/u;
  const summaryIndex = plainLines.findIndex((line) => compactCounts.test(line));
  const summary = compactCounts.exec(plainLines[summaryIndex] ?? "");
  const testCounts = summary ? { passed: Number(summary[1]), failed: Number(summary[2]) } : counts;
  if (testCounts === null) return null;
  const durationIndex = plainLines.findIndex((line) => /^\d+(?:\.\d+)?\s*ms$/u.test(line));
  const output = terminalOutputPlainText(text);
  const runnerDuration =
    /^(?:[ \t]*Duration[ \t]+|Time:[ \t]*)(\d+(?:\.\d+)?[ \t]*(?:ms|s))\b/mu.exec(output)?.[1];
  const nodeDuration = /^(?:[#ℹ][ \t]+)?duration_ms[ \t]+(\d+(?:\.\d+)?)\b/mu.exec(output)?.[1];
  return {
    ...testCounts,
    duration:
      plainLines[durationIndex] ??
      runnerDuration ??
      (nodeDuration === undefined ? undefined : `${nodeDuration} ms`),
    output: lines
      .filter((_, index) => index !== summaryIndex && index !== durationIndex)
      .join("\n"),
  };
}

export function terminalChoiceIndex(key: string, current: number, count: number): number | null {
  if (count === 0) return null;
  if (key === "ArrowDown") return (current + 1) % count;
  if (key === "ArrowUp") return current <= 0 ? count - 1 : current - 1;
  const index = /^[1-9]$/u.test(key) ? Number(key) - 1 : -1;
  return index >= 0 && index < count ? index : null;
}

export function terminalRunSummaries(
  runs: ReadonlyArray<OrchestrationV2Run>,
  turns: ReadonlyArray<OrchestrationV2ProviderTurn>,
) {
  const tokensByAttempt = new Map<
    NonNullable<OrchestrationV2ProviderTurn["runAttemptId"]>,
    number
  >();
  for (const turn of turns) {
    const usage = turn.turnTokenUsage;
    if (turn.runAttemptId === null || usage?.usageStatus !== "complete") continue;
    const tokens = usage.inputTokens + usage.outputTokens;
    tokensByAttempt.set(turn.runAttemptId, (tokensByAttempt.get(turn.runAttemptId) ?? 0) + tokens);
  }

  return new Map(
    runs.flatMap((run) => {
      if (!run.startedAt || !run.completedAt) return [];
      const elapsedMs =
        DateTime.toEpochMillis(run.completedAt) - DateTime.toEpochMillis(run.startedAt);
      if (elapsedMs < 1_000) return [];
      return [
        [
          run.id,
          {
            elapsedMs,
            tokens:
              run.activeAttemptId === null ? undefined : tokensByAttempt.get(run.activeAttemptId),
          },
        ] as const,
      ];
    }),
  );
}
