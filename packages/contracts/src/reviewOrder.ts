import * as Schema from "effect/Schema";
import {
  NonBlankString,
  NonNegativeInt,
  PositiveInt,
  RunId,
  ThreadId,
  TurnItemId,
} from "./baseSchemas.ts";
import { ReviewDiffPreviewError, ReviewDiffPreviewInput } from "./review.ts";

/** One turn of a chat, by its place in the chat's checkpoints. */
const ReviewOrderTurn = Schema.Struct({
  threadId: ThreadId,
  fromTurnCount: NonNegativeInt,
  toTurnCount: NonNegativeInt,
});

export const ReviewOrderInput = Schema.Struct({
  cwd: NonBlankString,
  sourceKind: Schema.Literals(["working-tree", "branch-range", "commit", "turn", "chat"]),
  baseRef: ReviewDiffPreviewInput.fields.baseRef,
  commitSha: ReviewDiffPreviewInput.fields.commitSha,
  turn: Schema.optionalKey(ReviewOrderTurn),
  /** The chat whose steps wrote the change. */
  threadId: Schema.optionalKey(ThreadId),
  /** Reads no change: the answer has the undone parts only. */
  undoneOnly: Schema.optionalKey(Schema.Boolean),
});
export type ReviewOrderInput = typeof ReviewOrderInput.Type;

export const ReviewPartGroup = Schema.Literals(["first", "follows", "other", "mechanical"]);
export type ReviewPartGroup = typeof ReviewPartGroup.Type;

export const ReviewPartKind = Schema.Literals([
  "behaviour",
  "signature",
  "added",
  "removed",
  "moved",
  "renamed",
  "format",
  "generated",
  "test",
  "docs",
  "config",
]);
export type ReviewPartKind = typeof ReviewPartKind.Type;

/** Clients skip a reason they do not know, so `kind` stays open. */
export const ReviewPartReason = Schema.Struct({
  kind: Schema.String,
  count: Schema.optionalKey(NonNegativeInt),
  detail: Schema.optionalKey(Schema.String),
});
export type ReviewPartReason = typeof ReviewPartReason.Type;

const ReviewPlace = Schema.Struct({
  path: Schema.String,
  line: PositiveInt,
});

export const ReviewPart = Schema.Struct({
  /** Made from the path, the symbol and the changed text, so only a changed part gets a new one. */
  id: Schema.String,
  path: Schema.String,
  previousPath: Schema.optionalKey(Schema.String),
  startLine: PositiveInt,
  endLine: PositiveInt,
  symbol: Schema.optionalKey(Schema.String),
  kind: ReviewPartKind,
  group: ReviewPartGroup,
  reasons: Schema.Array(ReviewPartReason),
  /** The part that caused this one. */
  follows: Schema.optionalKey(Schema.String),
  /** Set on mechanical parts only: the other path, the two names, or the manifest of a lock file. */
  proof: Schema.optionalKey(Schema.String),
  additions: NonNegativeInt,
  deletions: NonNegativeInt,
  patch: Schema.String,
  patchTruncated: Schema.optionalKey(Schema.Boolean),
  untouchedCallers: Schema.Array(Schema.Struct({ ...ReviewPlace.fields, certain: Schema.Boolean })),
  tests: Schema.Array(
    Schema.Struct({ ...ReviewPlace.fields, name: Schema.optionalKey(Schema.String) }),
  ),
  usuallyChangesWith: Schema.Array(
    Schema.Struct({ path: Schema.String, together: PositiveInt, of: PositiveInt }),
  ),
  /** The step of the chat that wrote these lines. */
  moment: Schema.optionalKey(
    Schema.Struct({ threadId: ThreadId, itemId: TurnItemId, runId: Schema.NullOr(RunId) }),
  ),
  looked: Schema.Boolean,
  canUndo: Schema.Boolean,
});
export type ReviewPart = typeof ReviewPart.Type;

/** The newest test command of the chat. `unknown`: its exit code does not tell the test result. */
export const ReviewTestRun = Schema.Struct({
  command: Schema.String,
  result: Schema.Literals(["passed", "failed", "unknown"]),
  afterLastEdit: Schema.Boolean,
  finishedAt: Schema.String,
});
export type ReviewTestRun = typeof ReviewTestRun.Type;

export const ReviewUndonePart = Schema.Struct({
  undoId: Schema.String,
  path: Schema.String,
  symbol: Schema.optionalKey(Schema.String),
  undoneAt: Schema.String,
});
export type ReviewUndonePart = typeof ReviewUndonePart.Type;

export const ReviewOrderResult = Schema.Struct({
  parts: Schema.Array(ReviewPart),
  /** `review` and `check` are FoxDB commands; `text` means names and text only. */
  facts: Schema.Literals(["review", "check", "text"]),
  testRun: Schema.NullOr(ReviewTestRun),
  undone: Schema.Array(ReviewUndonePart),
  skipped: Schema.Array(
    Schema.Struct({
      path: Schema.String,
      reason: Schema.Literals(["binary", "too-large", "submodule", "unreadable"]),
    }),
  ),
  truncated: Schema.Boolean,
  ms: NonNegativeInt,
});
export type ReviewOrderResult = typeof ReviewOrderResult.Type;

export const ReviewMarkPartsInput = Schema.Struct({
  cwd: NonBlankString,
  partIds: Schema.Array(Schema.String.check(Schema.isMaxLength(64))).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(2_000),
  ),
  looked: Schema.Boolean,
});
export type ReviewMarkPartsInput = typeof ReviewMarkPartsInput.Type;

const ReviewBlockLines = Schema.Array(Schema.String).check(Schema.isMaxLength(20_000));

/** A part by its id, or a file of the change: all of it, or the one block with these lines. */
export const ReviewUndoPartInput = Schema.Struct({
  order: ReviewOrderInput,
  partId: Schema.optionalKey(Schema.String),
  file: Schema.optionalKey(
    Schema.Struct({
      path: Schema.String,
      block: Schema.optionalKey(
        Schema.Struct({
          newStart: NonNegativeInt,
          removed: ReviewBlockLines,
          added: ReviewBlockLines,
        }),
      ),
    }),
  ),
});
export type ReviewUndoPartInput = typeof ReviewUndoPartInput.Type;

export const ReviewUndoPartResult = Schema.Struct({ undoId: Schema.String });
export type ReviewUndoPartResult = typeof ReviewUndoPartResult.Type;

export const ReviewRedoPartInput = Schema.Struct({ cwd: NonBlankString, undoId: Schema.String });
export type ReviewRedoPartInput = typeof ReviewRedoPartInput.Type;

export class ReviewPartError extends Schema.TaggedError<ReviewPartError>()("ReviewPartError", {
  /** `changed`: the file no longer holds the text of the part, so nothing was written. */
  reason: Schema.Literals(["changed", "not-found", "failed"]),
}) {
  override get message() {
    return this.reason === "changed"
      ? "The file has changed since. Nothing was written."
      : this.reason === "not-found"
        ? "This part is no longer in the change."
        : "The change could not be read or written.";
  }
}

export const ReviewOrderError = Schema.Union([ReviewDiffPreviewError, ReviewPartError]);
export type ReviewOrderError = typeof ReviewOrderError.Type;
