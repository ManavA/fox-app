import * as Schema from "effect/Schema";

import { NonNegativeInt, RunId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const PAGE_CHANGES_MAX_PICTURES = 12;

export const PageRect = Schema.Struct({
  x: Schema.Number,
  y: Schema.Number,
  width: Schema.Number,
  height: Schema.Number,
});
export type PageRect = typeof PageRect.Type;

export const PageElement = Schema.Struct({
  selector: Schema.String,
  tagName: Schema.String,
  html: Schema.String,
  text: Schema.String,
});
export type PageElement = typeof PageElement.Type;

/** Positions are in CSS pixels of the page. One side is null where the area exists only on the other. */
export const PageChangeArea = Schema.Struct({
  before: Schema.NullOr(PageRect),
  after: Schema.NullOr(PageRect),
  element: Schema.NullOr(PageElement),
});
export type PageChangeArea = typeof PageChangeArea.Type;

export const PagePictureRef = Schema.Struct({
  attachmentId: TrimmedNonEmptyString,
  width: Schema.Number,
  height: Schema.Number,
  sizeBytes: NonNegativeInt,
});
export type PagePictureRef = typeof PagePictureRef.Type;

export const PageViewState = Schema.Literals([
  "changed",
  "same",
  /** The page looks different on every load, so a difference proves nothing. */
  "unsteady",
  "added",
  "removed",
  "notCompared",
]);
export type PageViewState = typeof PageViewState.Type;

export const PageViewChange = Schema.Struct({
  id: Schema.String,
  /** Path and query of the page, without the address of the computer that served it. */
  path: Schema.String,
  url: Schema.String,
  title: Schema.String,
  width: NonNegativeInt,
  scheme: Schema.Literals(["light", "dark"]),
  state: PageViewState,
  before: Schema.NullOr(PagePictureRef),
  after: Schema.NullOr(PagePictureRef),
  areas: Schema.Array(PageChangeArea),
  /** Areas that move by themselves and were left out of the comparison. */
  moving: Schema.Array(PageRect),
  reason: Schema.NullOr(Schema.String),
});
export type PageViewChange = typeof PageViewChange.Type;

export const PageChangesRun = Schema.Struct({
  runId: RunId,
  threadId: ThreadId,
  /** The commit or saved tree the earlier state was built from; null when the open page was photographed. */
  baseCommit: Schema.NullOr(Schema.String),
  /** The files at the start of the run were not known, so older edits show as changes too. */
  fromLastCommit: Schema.optionalKey(Schema.Boolean),
  views: Schema.Array(PageViewChange),
  changedPages: NonNegativeInt,
  reason: Schema.NullOr(Schema.String),
  comparedAt: Schema.String,
  durationMs: NonNegativeInt,
  sizeBytes: NonNegativeInt,
});
export type PageChangesRun = typeof PageChangesRun.Type;

export const PageStartCommand = Schema.Struct({
  name: Schema.String,
  command: Schema.String,
  allowed: Schema.Boolean,
});
export type PageStartCommand = typeof PageStartCommand.Type;

export const PageChangesSnapshot = Schema.Struct({
  /** Newest first. */
  runs: Schema.Array(PageChangesRun),
  comparing: Schema.Boolean,
  start: Schema.NullOr(PageStartCommand),
});
export type PageChangesSnapshot = typeof PageChangesSnapshot.Type;

export const PageChangesCompareInput = Schema.Struct({
  threadId: ThreadId,
  /** The command the person saw and allowed. It must still be the project's command. */
  allowCommand: Schema.optionalKey(Schema.String),
});
export type PageChangesCompareInput = typeof PageChangesCompareInput.Type;

export class PageChangesError extends Schema.TaggedError<PageChangesError>()("PageChangesError", {
  reason: Schema.String,
  cause: Schema.optionalKey(Schema.Defect()),
}) {
  override get message(): string {
    return this.reason;
  }
}
