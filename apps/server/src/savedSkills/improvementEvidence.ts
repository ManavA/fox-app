import * as NodeUtil from "node:util";
import type {
  OrchestrationV2Run,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import type { SkillImprovementEvidence } from "@t3tools/contracts/savedSkills";
import { commandLine, recordedCheckKinds } from "@t3tools/shared/recorded-checks";
import { scrubFeedback, scrubPersonalText } from "@t3tools/shared/telemetryScrub";
import * as DateTime from "effect/DateTime";
import { recordedReplayCheck, recordedReplayTest } from "./improvementChecks.ts";

export function failedCheckDetail(name: string, output: string, cwd?: string) {
  const outputLines = NodeUtil.stripVTControlCharacters(output.slice(-16_384)).split(/\r?\n/u);
  const lines = outputLines
    .flatMap((raw, i) => {
      const line = raw.trim();
      if (/^error: [|>][-+]?$/iu.test(line)) return [outputLines[i + 1]?.trim() ?? ""];
      return /^(?:not ok\b|error\b|[\w]*Error:|FAIL\b|Expected\b)/iu.test(line) ? [line] : [];
    })
    .slice(0, 5);
  return scrubFeedback(scrubPersonalText([name, ...lines].join("\n")), cwd ? [cwd] : [])
    .replaceAll(/\s+/gu, " ")
    .trim();
}

function isCorrection(item: OrchestrationV2TurnItem) {
  return (
    item.type === "user_message" &&
    item.createdBy === "user" &&
    item.scheduledTaskId === undefined &&
    item.senderThreadId === undefined &&
    item.inputIntent === "steer"
  );
}

const knownDiagnostics = ["MODULE_NOT_FOUND", "ERR_MODULE_NOT_FOUND", "SyntaxError"] as const;

function checkDiagnostic(output: string) {
  const commandOutput = output.slice(-16_384);
  return knownDiagnostics.find((code) => commandOutput.includes(code));
}

export interface LearningCheck {
  readonly command: string;
  readonly firstFailed: boolean;
  readonly failures: number;
  readonly recovered: boolean;
  readonly evidenceId: string;
  readonly diagnostic?: (typeof knownDiagnostics)[number];
}

function learningCommand(command: string) {
  const file = recordedReplayTest(command);
  if (file !== undefined) {
    // The writer gets checked command names, never arguments, diagnostics or user text.
    return file.length <= 100 &&
      !/(?:password|secret|token|credential|api[-_]?key)/iu.test(file) &&
      scrubFeedback(scrubPersonalText(file), []) === file
      ? `node --test ${file}`
      : undefined;
  }
  const npm = recordedReplayCheck(command);
  if (npm === "npm:test") return "npm test";
  return npm?.startsWith("npm:") ? `npm run ${npm.slice(4)}` : undefined;
}

const SLOW_STEP_MS = 120_000;

export function noticeFinishedWork(
  run: Pick<OrchestrationV2Run, "id" | "status" | "completedAt" | "modelSelection">,
  items: ReadonlyArray<OrchestrationV2TurnItem>,
  undone: boolean,
  nextMessage?: OrchestrationV2TurnItem,
) {
  if (
    (run.status !== "completed" && !(undone && run.status === "rolled_back")) ||
    run.completedAt === null
  )
    return undefined;
  const finished = DateTime.toEpochMillis(run.completedAt);
  const evidence: SkillImprovementEvidence[] = [];
  const commands = new Map<string, { id: string; count: number }>();
  const failed = new Set<string>();
  const fixed = new Set<string>();
  const checks = new Map<string, LearningCheck>();
  let steers = 0;
  for (const item of items.toSorted(
    (a, b) =>
      (a.completedAt === null ? Infinity : DateTime.toEpochMillis(a.completedAt)) -
      (b.completedAt === null ? Infinity : DateTime.toEpochMillis(b.completedAt)),
  )) {
    if (item.runId !== run.id) continue;
    if (isCorrection(item)) steers++;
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
    const name = item.exitCode === undefined ? undefined : learningCommand(command);
    if (name !== undefined) {
      const key = JSON.stringify([item.cwd, name]);
      const previous = checks.get(key);
      const fails = item.exitCode !== 0;
      const diagnostic =
        previous?.diagnostic ?? (fails ? checkDiagnostic(item.output ?? "") : undefined);
      checks.set(key, {
        command: name,
        firstFailed: previous?.firstFailed ?? fails,
        failures: (previous?.failures ?? 0) + Number(fails),
        recovered: (previous?.recovered ?? false) || (!fails && (previous?.failures ?? 0) > 0),
        evidenceId:
          previous && (previous.failures > 0 || !fails) ? previous.evidenceId : `${item.id}:check`,
        ...(diagnostic === undefined ? {} : { diagnostic }),
      });
    }
    const kinds = recordedCheckKinds(command);
    if (kinds.length > 0 && item.exitCode !== undefined) {
      const invocation = JSON.stringify([item.cwd, command]);
      if (item.exitCode !== 0) {
        failed.add(invocation);
        evidence.push({
          id: `${item.id}:check`,
          kind: "failed-check",
          detail: failedCheckDetail(
            recordedReplayCheck(command) ?? kinds.join(", "),
            item.output ?? "",
            item.cwd,
          ),
        });
      } else if (failed.has(invocation) && !fixed.has(invocation)) {
        fixed.add(invocation);
        evidence.push({ id: `${item.id}:fixed`, kind: "fixed-check", detail: kinds.join(", ") });
      }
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
  if (steers > 0) {
    evidence.push({ id: `${run.id}:steer`, kind: "correction", detail: String(steers) });
  }
  if (nextMessage && nextMessage.runId !== run.id && isCorrection(nextMessage)) {
    evidence.push({ id: `${nextMessage.id}:correction`, kind: "correction", detail: "1" });
  }
  if (undone) evidence.push({ id: `${run.id}:undo`, kind: "undo", detail: "" });
  const { instanceId, model } = run.modelSelection;
  return { modelSelection: { instanceId, model }, evidence, checks: [...checks.values()] };
}
