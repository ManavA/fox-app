import { PositiveInt } from "@t3tools/contracts/baseSchemas";
import {
  CheckCallersError,
  type CheckCallersInput,
  type CheckCallersResult,
} from "@t3tools/contracts/project";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as FoxWorkspace from "./FoxWorkspace.ts";

export class FoxCheck extends Context.Service<
  FoxCheck,
  {
    readonly query: (
      input: CheckCallersInput,
    ) => Effect.Effect<CheckCallersResult, CheckCallersError>;
  }
>()("t3/project/FoxCheck") {}

const CheckReport = Schema.Struct({
  version: Schema.Literal(1),
  untouched: Schema.Array(
    Schema.Struct({
      path: Schema.String,
      line: PositiveInt,
      caller: Schema.NullOr(Schema.String),
      targets: Schema.Array(Schema.String),
    }),
  ),
});

const empty = (status: CheckCallersResult["status"]): CheckCallersResult => ({
  status,
  callers: [],
  omitted: 0,
});

const make = Effect.gen(function* () {
  const { resolve, inspect, answer, checkout, localize } = yield* FoxWorkspace.FoxWorkspace;

  const checkWorkspace = Effect.fn("FoxCheck.checkWorkspace")(function* (cwd: string) {
    const { executable } = yield* inspect(cwd);
    // Without --project, Fox verifies the current checkout before analyzing its diff.
    const { untouched } = yield* answer(executable, cwd, ["check", "--json"], CheckReport);
    if (untouched.length === 0) return empty("clean");
    const at = yield* checkout(cwd);
    const rows = yield* Effect.forEach(
      untouched,
      ({ path, line, caller, targets }) =>
        localize(at, { path, line, caller: caller ?? "(top)", target: targets.join(", ") }),
      { concurrency: 8 },
    );
    const callers = rows.filter((row) => row !== null);
    return { status: "misses" as const, callers, omitted: rows.length - callers.length };
  });

  const query = Effect.fn("FoxCheck.query")(function* (input: CheckCallersInput) {
    const cwd = yield* resolve(input).pipe(
      Effect.tapError(({ reason }) => Effect.logDebug("No workspace for fox check", { reason })),
      Effect.mapError(
        () => new CheckCallersError({ message: "The caller check workspace is unavailable." }),
      ),
    );
    return yield* checkWorkspace(cwd).pipe(
      Effect.catchTags({
        FoxError: ({ reason }) =>
          Effect.succeed(
            empty(
              reason === "missing"
                ? "unavailable"
                : reason === "too-old" || reason === "unindexed"
                  ? reason
                  : "error",
            ),
          ),
      }),
    );
  });

  return FoxCheck.of({ query });
});

export const layer = Layer.effect(FoxCheck, make);
