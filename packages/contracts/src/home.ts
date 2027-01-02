import * as Schema from "effect/Schema";

import { IsoDateTime, ProjectId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const HomeKind = Schema.Literals(["changes", "commit"]);
export type HomeKind = typeof HomeKind.Type;

/** Why files keep a result out: `lines` both sides changed, `present` a file is in the way,
 * `repository` a repository inside this one, `running` the folder changed meanwhile. */
export const HomeClashReason = Schema.Literals(["lines", "present", "repository", "running"]);
export type HomeClashReason = typeof HomeClashReason.Type;
export const HomeClash = Schema.Struct({ path: Schema.String, reason: HomeClashReason });
export type HomeClash = typeof HomeClash.Type;

export const HomeCommitBlock = Schema.Literals(["unfinished", "builds-on-changes", "no-identity"]);
export type HomeCommitBlock = typeof HomeCommitBlock.Type;

export const HomeFailureCode = Schema.Literals([
  "no-copy",
  "no-repository",
  "nothing",
  "busy",
  "clash",
  "commit-blocked",
  "other-branch",
  "not-added",
  "in-use",
  "has-work",
  "git",
]);
export class HomeFailure extends Schema.TaggedError<HomeFailure>()("HomeFailure", {
  code: HomeFailureCode,
  detail: Schema.String,
  clashes: Schema.optionalKey(Schema.Array(HomeClash)),
}) {
  override get message(): string {
    return this.detail;
  }
}

export const HomeAdded = Schema.Struct({
  id: TrimmedNonEmptyString,
  kind: HomeKind,
  files: Schema.Int,
  at: IsoDateTime,
  commit: Schema.optionalKey(Schema.String),
  hooksNotRun: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type HomeAdded = typeof HomeAdded.Type;

export const HomeStatus = Schema.Struct({
  /** `none` has no copy of its own, `empty` changed nothing, `working` still runs, `fitting`
   * waits for the agent, `clash` does not fit, `ready` fits, `added` is in the folder. */
  state: Schema.Literals(["none", "empty", "working", "ready", "clash", "fitting", "added"]),
  files: Schema.Int,
  lines: Schema.Int,
  clashes: Schema.Array(HomeClash),
  /** Repositories inside the copy with work that cannot be brought along. */
  leftOut: Schema.Array(Schema.String),
  /** Files Git ignores that no tool makes again. They go away with the copy. */
  ignored: Schema.optionalKey(
    Schema.Struct({
      files: Schema.Array(Schema.String),
      count: Schema.Int,
      revision: Schema.String,
    }),
  ),
  commitBlock: Schema.NullOr(HomeCommitBlock),
  added: Schema.NullOr(HomeAdded),
  /** The chat whose copy it goes to; null is the project folder. */
  target: Schema.NullOr(Schema.Struct({ threadId: ThreadId, title: Schema.String })),
  copyExists: Schema.Boolean,
});
export type HomeStatus = typeof HomeStatus.Type;

export const HomeThreadInput = Schema.Struct({ threadId: ThreadId });
export const HomeRemoveCopyInput = Schema.Struct({
  threadId: ThreadId,
  /** `ignored.revision` as the person saw it when they agreed to lose those files. */
  seen: Schema.optionalKey(Schema.String),
});
export type HomeRemoveCopyInput = typeof HomeRemoveCopyInput.Type;
export const HomeAddInput = Schema.Struct({
  threadId: ThreadId,
  kind: HomeKind,
  message: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(10_000))),
});
export type HomeAddInput = typeof HomeAddInput.Type;
export const HomeUndoInput = Schema.Struct({ threadId: ThreadId, id: TrimmedNonEmptyString });
export type HomeUndoInput = typeof HomeUndoInput.Type;

/** What a new chat in this project folder would share it with. */
export const HomeFolderInput = Schema.Struct({ projectId: ProjectId });
export const HomeFolder = Schema.Struct({
  repository: Schema.Boolean,
  changedFiles: Schema.Int,
  workingChats: Schema.Int,
});
export type HomeFolder = typeof HomeFolder.Type;

export const HomeChatFile = Schema.Struct({
  path: Schema.String,
  previousPath: Schema.optionalKey(Schema.String),
  additions: Schema.Int,
  deletions: Schema.Int,
  /** Other chats that changed this file, or may have, at the same time. */
  sharedWith: Schema.Array(Schema.Struct({ threadId: ThreadId, title: Schema.String })),
});
export type HomeChatFile = typeof HomeChatFile.Type;
export const HomeChatChangesInput = Schema.Struct({
  threadId: ThreadId,
  patch: Schema.optionalKey(Schema.Boolean),
  ignoreWhitespace: Schema.optionalKey(Schema.Boolean),
});
export type HomeChatChangesInput = typeof HomeChatChangesInput.Type;
export const HomeChatChanges = Schema.Struct({
  files: Schema.Array(HomeChatFile),
  patch: Schema.String,
  truncated: Schema.Boolean,
  /** False when a turn has no snapshot, so nothing can be said about it. */
  known: Schema.Boolean,
  /** While not `known`: files that hold what another chat last put into them. */
  others: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type HomeChatChanges = typeof HomeChatChanges.Type;
