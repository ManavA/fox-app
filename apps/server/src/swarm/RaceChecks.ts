import { FoxReadyResult } from "@t3tools/contracts/fox";
import type { RaceEvidence } from "@t3tools/contracts/swarm";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type { FoxWorkspace } from "../project/FoxWorkspace.ts";

const CheckOutput = Schema.Struct({
  failed: Schema.Array(Schema.Union([Schema.String, Schema.Struct({ name: Schema.String })])),
});
const parseOutput = Schema.decodeUnknownOption(Schema.fromJsonString(CheckOutput));

export const checkRaceResult = Effect.fn("RaceChecks.check")(function* (
  fox: FoxWorkspace["Service"],
  cwd: string,
  base: string,
): Effect.fn.Return<Pick<RaceEvidence, "checks" | "failedChecks" | "callers">> {
  const report = yield* fox
    .share(cwd, ["ready", "--base", base, "--json"], FoxReadyResult, true)
    .pipe(Effect.result);
  if (Result.isFailure(report)) {
    const noChecks = report.failure.reason === "missing" || report.failure.reason === "too-old";
    return { checks: noChecks ? "none" : "unavailable", callers: null, failedChecks: [] };
  }
  const ready = report.success;
  const callers = ready.callers.untouched;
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
  if (result.code === 0) return { checks: "passed", callers, failedChecks: [] };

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
