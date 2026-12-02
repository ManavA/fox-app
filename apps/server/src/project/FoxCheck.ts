import { CheckCallersError, type CheckCallersInput, CheckCallersResult } from "@t3tools/contracts";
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

    const status = yield* run(executable, cwd, ["status"]);
    if (status.stdoutInvalidUtf8 || status.stderrInvalidUtf8) return emptyFoxCheck("error");
    if (status.code !== 0) {
      return /^no store yet\b/u.test(status.stdout)
        ? emptyFoxCheck("unindexed")
        : emptyFoxCheck("error");
    }
    if (FoxWorkspace.parseIndexRoot(status.stdout) !== cwd) return emptyFoxCheck("unindexed");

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
