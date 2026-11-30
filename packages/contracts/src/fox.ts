import * as Schema from "effect/Schema";
import { NonNegativeInt, ProjectId } from "./baseSchemas.ts";

const FoxReference = Schema.String.check(Schema.isPattern(/^h:[0-9a-f]+$/));

export const FoxReadInput = Schema.Struct({
  projectId: ProjectId,
  view: Schema.Literals(["memory", "board"]),
  cursor: Schema.optional(NonNegativeInt),
  kind: Schema.optional(Schema.String.check(Schema.isPattern(/^[a-z][a-z-]{0,31}$/))),
  query: Schema.optional(Schema.String.check(Schema.isMaxLength(200))),
  reference: Schema.optional(FoxReference),
});
export type FoxReadInput = typeof FoxReadInput.Type;

export const FoxEntry = Schema.Struct({
  id: FoxReference,
  kind: Schema.String,
  date: Schema.NullOr(Schema.String),
  author: Schema.NullOr(Schema.String),
  title: Schema.String,
  topic: Schema.NullOr(Schema.String),
  claimedBy: Schema.NullOr(Schema.String),
  parentId: Schema.NullOr(FoxReference),
  body: Schema.optional(Schema.String),
});
export type FoxEntry = typeof FoxEntry.Type;

export const FoxReadResult = Schema.Struct({
  entries: Schema.Array(FoxEntry),
  nextCursor: Schema.NullOr(NonNegativeInt),
});
export type FoxReadResult = typeof FoxReadResult.Type;

export class FoxReadError extends Schema.TaggedError<FoxReadError>()("FoxReadError", {
  reason: Schema.Literals(["unavailable", "unindexed", "project-not-found", "failed"]),
  message: Schema.String,
}) {}
