import { checkFocusRequest } from "../decisionEngine/requests.ts";
import { PositiveInt } from "@t3tools/contracts/baseSchemas";
import {
  CheckCallersError,
  type CheckCallersInput,
  type CheckCallersResult,
} from "@t3tools/contracts/project";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as DecisionEngine from "../decisionEngine/DecisionEngine.ts";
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
  const engine = Option.getOrUndefined(yield* Effect.serviceOption(DecisionEngine.DecisionEngine));
  const { resolve, inspect, answer, checkout, localize } = yield* FoxWorkspace.FoxWorkspace;

  const scope = yield* Effect.scope;
  const ordering = new Map<string, { revision: number; retryAt: number; secondFirst: boolean }>();
  const pending = new Set<string>();
  const secondFirst = Effect.fnUntraced(function* (request: ReturnType<typeof checkFocusRequest>) {
    if (!engine) return false;
    const key = Object.values(request.state)
      .map((value) => `${value.length}:${value}`)
      .join("");
    const revision = yield* engine.revision;
    const now = yield* Clock.currentTimeMillis;
    const cached = ordering.get(key);
    if (cached?.revision === revision && now < cached.retryAt) return cached.secondFirst;
    if (!pending.has(key) && pending.size < 3) {
      pending.add(key);
      yield* engine.decide(request).pipe(
        Effect.tap((choice) =>
          Effect.sync(() => {
            if (ordering.size >= 256) {
              const oldest = ordering.keys().next();
              if (!oldest.done) ordering.delete(oldest.value);
            }
            ordering.set(key, {
              revision,
              retryAt: choice.by === "fallback" ? now + 30_000 : Infinity,
              secondFirst: choice.choice === "second",
            });
          }),
        ),
        Effect.ensuring(
          Effect.sync(() => {
            pending.delete(key);
          }),
        ),
        Effect.forkIn(scope),
      );
    }
    return false;
  });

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
    const [first, second, ...rest] = callers;
    if (first && second && (yield* secondFirst(checkFocusRequest(first, second)))) {
      return {
        status: "misses" as const,
        callers: [second, first, ...rest],
        omitted: rows.length - callers.length,
      };
    }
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
