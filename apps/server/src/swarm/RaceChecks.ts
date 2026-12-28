import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import {
  commandLine,
  commandRunsInsideCheckout,
  isCompoundCheck,
  isReadOnlyCommand,
  recordedCheckKind,
} from "@t3tools/shared/recorded-checks";
import * as DateTime from "effect/DateTime";
import { FoxReadyResult } from "@t3tools/contracts/fox";
import type { RaceEvidence } from "@t3tools/contracts/swarm";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type { FoxWorkspace } from "../project/FoxWorkspace.ts";

export function recordedRaceChecks(
  items: ReadonlyArray<OrchestrationV2TurnItem>,
  checkout: string,
  completedAt: DateTime.Utc,
) {
  if (items.some(({ deferredWork }) => deferredWork !== undefined)) return undefined;
  const lastChange = items.reduce((latest, item) => {
    if (item.type !== "file_change" || item.toolNonExecutionKind !== undefined) return latest;
    const at = item.completedAt ?? item.startedAt;
    return at === null ? latest : Math.max(latest, DateTime.toEpochMillis(at));
  }, -Infinity);
  const ending = DateTime.toEpochMillis(completedAt);
  const executions = items.filter(
    (item): item is Extract<OrchestrationV2TurnItem, { type: "command_execution" }> =>
      item.type === "command_execution" &&
      item.toolNonExecutionKind === undefined &&
      (item.startedAt === null || DateTime.toEpochMillis(item.startedAt) <= ending),
  );
  const lastWrite = executions.reduce<{ id: string; at: number; previous: number } | undefined>(
    (latest, item) => {
      if (isReadOnlyCommand(item.input)) return latest;
      const at = item.completedAt === null ? Infinity : DateTime.toEpochMillis(item.completedAt);
      if (latest === undefined || at >= latest.at) {
        return { id: item.id, at, previous: latest?.at ?? -Infinity };
      }
      if (at > latest.previous) latest.previous = at;
      return latest;
    },
    undefined,
  );
  const commands = new Set<string>();
  const failures = new Set<string>();
  for (const item of executions) {
    if (
      item.completedAt !== null &&
      DateTime.toEpochMillis(item.completedAt) <= ending &&
      item.startedAt !== null &&
      DateTime.toEpochMillis(item.startedAt) >
        Math.max(
          lastChange,
          (lastWrite?.id === item.id ? lastWrite.previous : lastWrite?.at) ?? -Infinity,
        ) &&
      item.exitCode !== undefined &&
      (item.exitCode === 0 || !isCompoundCheck(item.input)) &&
      item.cwd !== undefined &&
      recordedCheckKind(item.input) !== null &&
      commandRunsInsideCheckout(item.input, item.cwd, checkout)
    ) {
      const command = commandLine(item.input);
      commands.add(command);
      if (item.exitCode !== 0) failures.add(command);
    }
  }
  const checkCommands = [...commands];
  if (checkCommands.length === 0) return undefined;
  const failedChecks = [...failures];
  return {
    checks: failedChecks.length > 0 ? ("failed" as const) : ("passed" as const),
    failedChecks,
    checkCommands,
  };
}

const CheckOutput = Schema.Struct({
  failed: Schema.Array(Schema.Union([Schema.String, Schema.Struct({ name: Schema.String })])),
});
const parseOutput = Schema.decodeUnknownOption(Schema.fromJsonString(CheckOutput));

export const checkRaceResult = Effect.fn("RaceChecks.check")(function* (
  fox: FoxWorkspace["Service"],
  cwd: string,
  base: string,
  recorded: ReturnType<typeof recordedRaceChecks>,
): Effect.fn.Return<Pick<RaceEvidence, "checks" | "failedChecks" | "callers" | "checkCommands">> {
  const report = yield* fox
    .share(cwd, ["ready", "--base", base, "--json"], FoxReadyResult, true)
    .pipe(Effect.result);
  if (Result.isFailure(report)) {
    if (recorded !== undefined) return { ...recorded, callers: null };
    const noChecks = report.failure.reason === "missing" || report.failure.reason === "too-old";
    return { checks: noChecks ? "none" : "unavailable", callers: null, failedChecks: [] };
  }
  const ready = report.success;
  const callers =
    ready.callers.status === "unknown" ||
    ready.callers.status === "not_run" ||
    ready.callers.status === "not_needed"
      ? null
      : ready.callers.untouched;
  if (recorded !== undefined) return { ...recorded, callers };
  if (ready.tests.selected === 0 || ready.tests.status === "not_needed") {
    return { checks: "none", callers, failedChecks: [] };
  }
  if (ready.tests.selected === null) return { checks: "unavailable", callers, failedChecks: [] };

  const result = yield* fox.inspect(cwd).pipe(
    Effect.flatMap(({ executable }) => fox.testDiff(executable, cwd, base)),
    Effect.orElseSucceed(() => null),
  );
  if (result === null || result.code === null || result.timedOut) {
    return { checks: "unavailable", callers, failedChecks: [] };
  }
  if (result.code === 0)
    return { checks: "passed", callers, failedChecks: [], checkCommands: ["fox tests diff --run"] };

  const output = parseOutput(result.stdout);
  if (output._tag === "None" && result.code !== 1) {
    return { checks: "unavailable", callers, failedChecks: [] };
  }
  return {
    checks: "failed",
    callers,
    failedChecks:
      output._tag === "Some"
        ? output.value.failed.map((failure) =>
            typeof failure === "string" ? failure : failure.name,
          )
        : ["Fox tests"],
  };
});
