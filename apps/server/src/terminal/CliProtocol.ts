import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";

export const State = Schema.Literals(["idle", "working", "needs-you", "done", "failed"]);
export const Row = Schema.Struct({
  threadId: ThreadId,
  terminalId: Schema.String,
  name: Schema.String,
  program: Schema.NullOr(Schema.String),
  cwd: Schema.String,
  state: State,
  message: Schema.NullOr(Schema.String),
  exitCode: Schema.NullOr(Schema.Int),
});
export const WaitReason = Schema.Literals([
  "idle",
  "needs-you",
  "done",
  "failed",
  "exit",
  "text",
  "timeout",
  "ended",
]);
export const TerminalCliResult = Schema.Struct({
  terminals: Schema.optionalKey(Schema.Array(Row)),
  terminalId: Schema.optionalKey(Schema.String),
  output: Schema.optionalKey(Schema.String),
  reason: Schema.optionalKey(WaitReason),
});

export const isWaitCondition = (value: string) =>
  value === "idle" ||
  value === "needs-you" ||
  value === "done" ||
  value === "failed" ||
  value === "exit" ||
  (value.startsWith("text:") && value.length > 5);
