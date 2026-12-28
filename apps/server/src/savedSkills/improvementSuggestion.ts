import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import * as Effect from "effect/Effect";

import type * as ProcessRunner from "../processRunner.ts";
import { bestRecordedAgent } from "./agentImprovement.ts";
import type { ImprovementChecks } from "./improvementChecks.ts";
import type { RecordedSkillTask } from "./improvementHistory.ts";
import { resolveTrialBase } from "./improvementWorktree.ts";

const agentKey = (selection: ModelSelection) =>
  JSON.stringify([selection.instanceId, selection.model]);
const taskKey = (task: RecordedSkillTask) =>
  JSON.stringify([task.prompt, task.tests, task.selection.options ?? []]);

export const readImprovementSuggestion = Effect.fn("SkillImprovement.readSuggestion")(function* (
  runner: ProcessRunner.ProcessRunner["Service"],
  tasks: ReadonlyArray<RecordedSkillTask>,
) {
  const agents = new Map<string, ModelSelection>();
  const groups: Array<{ outcomes: Map<string, ImprovementChecks> }> = [];
  const byTask = Map.groupBy(
    tasks.filter((task) => !task.rolledBack),
    taskKey,
  );
  for (const matches of byTask.values()) {
    if (new Set(matches.map(({ selection }) => agentKey(selection))).size < 2) continue;
    const byCommit = new Map<string, Map<string, ImprovementChecks>>();
    for (const task of matches) {
      const commit = yield* resolveTrialBase(runner, task.root, task.baseline, "tree");
      if (!commit) continue;
      const key = agentKey(task.selection);
      const outcomes = byCommit.get(commit) ?? new Map<string, ImprovementChecks>();
      // Keep just the latest recorded result for a model on this task and base.
      if (!outcomes.has(key)) outcomes.set(key, task.results);
      byCommit.set(commit, outcomes);
      agents.set(key, task.selection);
    }
    for (const outcomes of byCommit.values()) {
      if (outcomes.size > 1) groups.push({ outcomes });
    }
  }
  const winner = bestRecordedAgent(groups);
  if (winner) return agents.get(winner);
});
