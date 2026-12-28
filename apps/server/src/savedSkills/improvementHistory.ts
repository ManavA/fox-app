import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { SkillImprovementEvidence } from "@t3tools/contracts/savedSkills";
import { commandLine } from "@t3tools/shared/recorded-checks";
import { scrubPersonalText } from "@t3tools/shared/telemetryScrub";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import type { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import type { ImprovementChecks } from "./improvementChecks.ts";
import { noticeFinishedWork } from "./improvementEvidence.ts";

export function recordedReplayTest(input: string) {
  const line = commandLine(input);
  const file =
    /^node[ \t]+--test[ \t]+(?:\.\/)?([a-zA-Z0-9_][a-zA-Z0-9_./-]*\.(?:js|mjs|cjs))$/u.exec(
      line,
    )?.[1];
  return file?.split("/").some((part) => part === "" || part === "." || part === "..")
    ? undefined
    : file;
}

export function recordedReplayCheck(input: string) {
  const script = /^npm[ 	]+run[ 	]+(test|build|lint|typecheck|check|acceptance)$/u.exec(
    commandLine(input),
  )?.[1];
  if (script !== undefined) return `npm:${script}`;
  if (commandLine(input) === "npm test") return "npm:test";
  return recordedReplayTest(input);
}

export interface RecordedSkillTask {
  readonly id: string;
  readonly hidden: boolean;
  readonly root: string;
  readonly baseline: string;
  readonly prompt: string;
  readonly selection: ModelSelection;
  readonly rolledBack: boolean;
  readonly results: ImprovementChecks;
  readonly tests: ReadonlyArray<string>;
  readonly evidence: ReadonlyArray<SkillImprovementEvidence>;
  readonly finishedAt: number;
}

export const readSkillHistory = Effect.fn("SkillImprovement.history")(function* (
  store: ProjectionStoreV2["Service"],
  project: ProjectId,
) {
  const threads = (yield* store.listActiveThreads(project)).slice(0, 12);
  const tasks: RecordedSkillTask[] = [];
  for (const { id } of threads) {
    const records = yield* store.getThreadRecords(id, ["runs", "checkpointScopes", "checkpoints"], {
      latestRunLimit: 12,
    });
    if (records.thread.lineage.sideChat === true || records.thread.delegatedFrom != null) continue;
    const { turnItems } = yield* store.getThreadRecords(id, ["turnItems"], {
      turnItemRunIds: records.runs.map((run) => run.id),
      turnItemTypes: ["user_message", "command_execution"],
    });
    const byRun = Map.groupBy(turnItems, (item) => item.runId);
    const messages = turnItems
      .filter((item) => item.type === "user_message")
      .toSorted((a, b) => a.ordinal - b.ordinal);
    for (const run of records.runs) {
      if (run.status !== "completed" && run.status !== "rolled_back") continue;
      if (run.completedAt === null) continue;
      const items = byRun.get(run.id) ?? [];
      const promptIndex = messages.findIndex((item) => item.messageId === run.userMessageId);
      const user = messages[promptIndex];
      if (
        user?.createdBy !== "user" ||
        user.scheduledTaskId !== undefined ||
        user.senderThreadId !== undefined ||
        user.attachments.length > 0
      )
        continue;
      const end = records.checkpoints.find((item) => item.id === run.checkpointId);
      const scope = records.checkpointScopes.find((item) => item.id === end?.scopeId);
      const baseline = records.checkpoints.find(
        (item) =>
          item.scopeId === scope?.id &&
          item.ordinalWithinScope === run.ordinal - 1 &&
          item.status === "ready" &&
          !item.conversationOnly &&
          (end?.parentCheckpointId == null || item.id === end.parentCheckpointId),
      );
      if (!scope || !baseline) continue;
      const results: Record<string, "passed" | "failed"> = {};
      for (const item of items) {
        if (
          item.type !== "command_execution" ||
          item.cwd !== scope.cwd ||
          item.exitCode === undefined ||
          item.toolNonExecutionKind !== undefined ||
          item.deferredWork !== undefined ||
          item.completedAt === null
        )
          continue;
        const file = recordedReplayCheck(item.input);
        if (file !== undefined) results[file] = item.exitCode === 0 ? "passed" : "failed";
      }
      const tests = Object.keys(results).sort().slice(0, 4);
      if (tests.length === 0) continue;
      const prompt = scrubPersonalText(user.text).trim();
      if (prompt.length === 0 || prompt.length > 4_000) continue;
      const facts = noticeFinishedWork(
        run,
        items,
        run.status === "rolled_back",
        messages[promptIndex + 1],
      );
      tasks.push({
        id: run.id,
        hidden: false,
        root: scope.cwd,
        baseline: baseline.ref,
        prompt,
        selection: run.modelSelection,
        rolledBack: run.status === "rolled_back",
        results,
        tests,
        evidence: facts?.evidence ?? [],
        finishedAt: DateTime.toEpochMillis(run.completedAt),
      });
    }
  }
  // Holdouts never contribute evidence to the proposer. The same task stays held out across rounds.
  const ordered = tasks.toSorted((a, b) => b.finishedAt - a.finishedAt || a.id.localeCompare(b.id));
  return ordered.map((task) => ({
    ...task,
    hidden:
      [...task.id].reduce((hash, char) => (Math.imul(hash, 31) + char.charCodeAt(0)) | 0, 0) % 3 ===
      0,
  }));
});
