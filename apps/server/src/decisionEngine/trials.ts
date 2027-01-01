// oxlint-disable effecttsgo/node-builtin-import -- Trial identity hashes checked-in cases and verified artifacts.
import * as NodeCrypto from "node:crypto";
import type { DecisionKind, DecisionTrialScore } from "@t3tools/contracts/decisionEngine";
import * as Schema from "effect/Schema";
import type { LocalModel } from "@t3tools/contracts/localModels";
import { type AskModel, DecisionEngineCore, decisionRulesVersion } from "./engine.ts";
import { checkFocusRequest, lessonRelevanceRequest, workerQuestionRequest } from "./requests.ts";
import cases from "./trialCases.json" with { type: "json" };
import holdout from "./trialHoldout.json" with { type: "json" };

const scoringVersion = 2;
const Caller = Schema.Struct({ path: Schema.String, caller: Schema.String, target: Schema.String });
const decodeCases = Schema.decodeUnknownSync(
  Schema.Array(
    Schema.Union([
      Schema.Struct({
        kind: Schema.Literal("worker-question"),
        text: Schema.String,
        expected: Schema.Literals(["question", "report"]),
      }),
      Schema.Struct({
        kind: Schema.Literal("lesson-relevance"),
        task: Schema.String,
        lesson: Schema.String,
        exact: Schema.optionalKey(Schema.Boolean),
        expected: Schema.Literals(["relevant", "unrelated"]),
      }),
      Schema.Struct({
        kind: Schema.Literal("check-focus"),
        first: Caller,
        second: Caller,
        expected: Schema.Literals(["first", "second"]),
      }),
    ]),
  ),
);
const datasets = { development: decodeCases(cases), heldOut: decodeCases(holdout) };

const trialVersion = NodeCrypto.createHash("sha256")
  .update(JSON.stringify({ datasets, decisionRulesVersion, scoringVersion }))
  .digest("hex");

export function trialFingerprint(
  model: Pick<LocalModel, "id" | "files" | "revision">,
  runner: string,
) {
  return NodeCrypto.createHash("sha256")
    .update(JSON.stringify({ model, runner, trialVersion }))
    .digest("hex");
}

export async function scoreTrial(
  engine: DecisionEngineCore,
  kind: DecisionKind,
  split: keyof typeof datasets,
  ask?: AskModel,
  signal?: AbortSignal,
): Promise<DecisionTrialScore> {
  let right = 0;
  let wrong = 0;
  let unsure = 0;
  let harmful = 0;
  let calls = 0;
  const durations: number[] = [];
  const timedAsk: AskModel | undefined =
    ask &&
    (async (request, decisionSignal) => {
      calls++;
      const start = performance.now();
      const response = await ask(
        request,
        signal ? AbortSignal.any([signal, decisionSignal]) : decisionSignal,
      );
      if (response) durations.push(performance.now() - start);
      return response;
    });
  for (const sample of datasets[split]) {
    if (sample.kind !== kind) continue;
    signal?.throwIfAborted();
    const request =
      sample.kind === "worker-question"
        ? workerQuestionRequest(sample.text)
        : sample.kind === "lesson-relevance"
          ? lessonRelevanceRequest(sample.task, sample.lesson, sample.exact ?? false)
          : checkFocusRequest(sample.first, sample.second);
    const result = await engine.decide(request, timedAsk, false);
    signal?.throwIfAborted();
    if (calls !== durations.length) throw new Error("A model call in the trial failed.");
    if (result.choice === sample.expected) right++;
    else {
      wrong++;
      if (kind === "worker-question" && sample.expected === "question") harmful++;
    }
    if (result.by === "fallback") unsure++;
  }
  durations.sort((a, b) => a - b);
  const middle = Math.floor(durations.length / 2);
  return {
    right,
    wrong,
    unsure,
    harmful,
    modelCalls: calls,
    medianMs:
      ((durations[middle] ?? 0) + (durations[Math.floor((durations.length - 1) / 2)] ?? 0)) / 2,
  };
}
