import {
  CheckCallersError,
  type CheckCallersInput,
  CheckCallersResult,
} from "@t3tools/contracts/project";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { emptyFoxCheck, parseFoxCheck } from "./FoxCheckOutput.ts";
import * as FoxWorkspace from "./FoxWorkspace.ts";

export class FoxCheck extends Context.Service<
  FoxCheck,
  {
    readonly query: (
      input: CheckCallersInput,
    ) => Effect.Effect<CheckCallersResult, CheckCallersError>;
  }
>()("t3/project/FoxCheck") {}

const decodeResult = Schema.decodeEffect(CheckCallersResult);

const make = Effect.gen(function* () {
  const { resolveWorkspace, findFoxExecutable, run, localize } = yield* FoxWorkspace.make;

  const checkWorkspace = Effect.fn("FoxCheck.checkWorkspace")(function* (cwd: string) {
    const executable = yield* findFoxExecutable("fox");
    if (!executable) return emptyFoxCheck("unavailable");

    // Fox reports repository-relative paths even when launched in a subdirectory.
    const prefix = yield* run("git", cwd, ["rev-parse", "--show-prefix"]);
    if (prefix.stdoutInvalidUtf8 || prefix.stderrInvalidUtf8) return emptyFoxCheck("error");
    if (prefix.code !== 0 || (prefix.stdout !== "\n" && prefix.stdout !== "\r\n")) {
      return emptyFoxCheck("unindexed");
    }

    // Without --project, Fox verifies the current checkout before analyzing its diff.
    const output = yield* run(executable, cwd, ["check"]);
    if (output.stdoutInvalidUtf8 || output.stderrInvalidUtf8) return emptyFoxCheck("error");
    const report = parseFoxCheck(output.code, output.stdout, output.stderr);
    if (report.status !== "misses") return report;

    const rows = yield* Effect.forEach(report.callers, (row) => localize(cwd, row), {
      concurrency: 8,
    });
    const callers = rows.filter((row) => row !== null);
    return yield* decodeResult({
      ...report,
      callers,
      omitted: report.omitted + rows.length - callers.length,
    });
  });

  const query = Effect.fn("FoxCheck.query")(function* (input: CheckCallersInput) {
    const workspaceError = () =>
      new CheckCallersError({ message: "The caller check workspace is unavailable." });
    const cwd = yield* resolveWorkspace(input).pipe(Effect.mapError(workspaceError));
    if (cwd === undefined) return yield* workspaceError();
    return yield* checkWorkspace(cwd).pipe(Effect.orElseSucceed(() => emptyFoxCheck("error")));
  });

  return FoxCheck.of({ query });
});

export const layer = Layer.effect(FoxCheck, make);
