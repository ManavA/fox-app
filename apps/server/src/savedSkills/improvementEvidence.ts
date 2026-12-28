import type {
  OrchestrationV2Run,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import type { SkillImprovementEvidence } from "@t3tools/contracts/savedSkills";
import { commandLine, recordedCheckKinds } from "@t3tools/shared/recorded-checks";
import * as DateTime from "effect/DateTime";

const SLOW_STEP_MS = 120_000;

export function noticeFinishedWork(
  run: Pick<OrchestrationV2Run, "id" | "status" | "completedAt" | "modelSelection">,
  items: ReadonlyArray<OrchestrationV2TurnItem>,
  undone: boolean,
) {
  if (run.status !== "completed" || run.completedAt === null) return undefined;
  const finished = DateTime.toEpochMillis(run.completedAt);
  const evidence: SkillImprovementEvidence[] = [];
  const commands = new Map<string, { id: string; count: number }>();
  let steers = 0;
  for (const item of items) {
    if (item.runId !== run.id) continue;
    if (
      item.type === "user_message" &&
      item.createdBy === "user" &&
      item.scheduledTaskId === undefined &&
      item.senderThreadId === undefined &&
      item.inputIntent === "steer"
    )
      steers++;
    if (
      item.type !== "command_execution" ||
      item.toolNonExecutionKind !== undefined ||
      item.deferredWork !== undefined ||
      item.completedAt === null
    )
      continue;
    const completed = DateTime.toEpochMillis(item.completedAt);
    if (completed > finished) continue;
    const command = commandLine(item.input);
    const repeated = commands.get(command);
    if (repeated) repeated.count++;
    else commands.set(command, { id: item.id, count: 1 });
    const kinds = recordedCheckKinds(command);
    if (item.exitCode !== undefined && item.exitCode !== 0 && kinds.length > 0) {
      evidence.push({ id: `${item.id}:check`, kind: "failed-check", detail: kinds.join(", ") });
    }
    if (item.startedAt !== null) {
      const elapsed = completed - DateTime.toEpochMillis(item.startedAt);
      if (elapsed >= SLOW_STEP_MS) {
        evidence.push({
          id: `${item.id}:slow`,
          kind: "slow-step",
          detail: String(Math.floor(elapsed / 1000)),
        });
      }
    }
  }
  for (const { id, count } of commands.values()) {
    if (count > 1)
      evidence.push({ id: `${id}:repeat`, kind: "repeated-command", detail: String(count) });
  }
  if (steers > 1) {
    evidence.push({ id: `${run.id}:steer`, kind: "correction", detail: String(steers) });
  }
  if (undone) evidence.push({ id: `${run.id}:undo`, kind: "undo", detail: "" });
  const { instanceId, model } = run.modelSelection;
  return { modelSelection: { instanceId, model }, evidence };
}
