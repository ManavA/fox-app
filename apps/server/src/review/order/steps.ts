import type { ReviewTestRun } from "@t3tools/contracts/reviewOrder";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { Part } from "./parts.ts";

/** The fields of a stored chat step that say what it wrote or ran. */
const Payload = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("file_change"),
    fileName: Schema.String,
    updatedAt: Schema.String,
    diffStr: Schema.optionalKey(Schema.String),
    oldStr: Schema.optionalKey(Schema.String),
    newStr: Schema.optionalKey(Schema.String),
    changes: Schema.optionalKey(Schema.Array(Schema.Struct({ path: Schema.String }))),
  }),
  Schema.Struct({
    type: Schema.Literal("command_execution"),
    input: Schema.String,
    startedAt: Schema.NullOr(Schema.String),
    completedAt: Schema.NullOr(Schema.String),
    exitCode: Schema.optionalKey(Schema.Number),
    outputIndicatesFailure: Schema.optionalKey(Schema.Boolean),
  }),
]);
const decode = Schema.decodeUnknownOption(Schema.fromJsonString(Payload));

export interface Step {
  readonly id: string;
  readonly runId: string | null;
  readonly payload: typeof Payload.Type;
}

export function readStep(row: {
  readonly id: string;
  readonly runId: string | null;
  readonly payload: string;
}): Step | null {
  const payload = Option.getOrNull(decode(row.payload));
  return payload === null ? null : { id: row.id, runId: row.runId, payload };
}

const samePath = (recorded: string, root: string, path: string) => {
  const given = recorded.replaceAll("\\", "/").replace(/^\.\//, "");
  return given === path || given === `${root}/${path}` || path.endsWith(`/${given}`);
};

const told = (line: string) => line.trim();

/** The newest step whose own text holds most of the changed lines. `steps` start with the newest. */
export function findMoment(part: Part, root: string, steps: ReadonlyArray<Step>): Step | null {
  const { path } = part.source.file;
  const added = part.runs.flatMap((run) => run.newLines);
  const removes = added.every((line) => told(line).length < 4);
  const lines = [...new Set((removes ? part.runs.flatMap((run) => run.oldLines) : added).map(told))]
    .filter((line) => line.length >= 4)
    .slice(0, 60);
  if (lines.length === 0) return null;
  let best: { readonly step: Step; readonly share: number } | null = null;
  for (const step of steps) {
    const { payload } = step;
    if (payload.type !== "file_change") continue;
    const names = [payload.fileName, ...(payload.changes ?? []).map((change) => change.path)];
    if (!names.some((name) => samePath(name, root, path))) continue;
    const sign = removes ? "-" : "+";
    const plain = removes ? payload.oldStr : payload.newStr;
    const written = new Set([
      ...(plain ?? "").split("\n").map(told),
      ...(payload.diffStr ?? "")
        .split("\n")
        .filter((line) => line.startsWith(sign))
        .map((line) => told(line.slice(1))),
    ]);
    const share = lines.filter((line) => written.has(line)).length / lines.length;
    if (share > (best?.share ?? 0)) best = { step, share };
    if (share === 1) break;
  }
  return best !== null && best.share >= 0.5 ? best.step : null;
}

const TEST_COMMAND =
  /\b(?:vitest|jest|pytest|mocha|ava|rspec|phpunit|ctest|tox|playwright\s+test|cypress\s+run|(?:cargo|go|swift|dotnet|deno|bun|mix|flutter|dart|zig|rails|make|just)\s+(?:nextest|test)\b|xcodebuild\b.*\btest|(?:gradlew?|mvnw?)\b.*\b\w*test\w*|(?:npm|pnpm|yarn|bun|vp|npx)\s+(?:exec\s+\S+\s+|run\s+|-\S+\s+)*\S*test\S*|fox\s+tests\b.*--run)/i;

/** The newest test command of the chat, or null when it ran none. */
export function testRunOf(
  steps: ReadonlyArray<Step>,
  lastEdit: number | null,
): ReviewTestRun | null {
  for (const { payload } of steps) {
    if (payload.type !== "command_execution" || payload.completedAt === null) continue;
    if (!TEST_COMMAND.test(payload.input)) continue;
    // The exit code of a pipe or a list is that of its last command.
    const plain = !/[|;\n]|&\s*$/.test(payload.input.trim());
    const result =
      payload.outputIndicatesFailure === true
        ? "failed"
        : !plain || payload.exitCode === undefined
          ? "unknown"
          : payload.exitCode === 0
            ? "passed"
            : "failed";
    const command = payload.input.trim();
    return {
      command: command.length > 300 ? `${command.slice(0, 299)}…` : command,
      result,
      afterLastEdit:
        lastEdit !== null && Date.parse(payload.startedAt ?? payload.completedAt) > lastEdit,
      finishedAt: payload.completedAt,
    };
  }
  return null;
}
