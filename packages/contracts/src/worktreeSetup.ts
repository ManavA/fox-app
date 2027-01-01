import * as Schema from "effect/Schema";

import {
  GitRefName,
  IsoDateTime,
  NonNegativeInt,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";

/** Producers clamp free text to these before publishing so encoding never fails. */
export const WORKTREE_SETUP_DETAIL_MAX_LENGTH = 200;
export const WORKTREE_SETUP_TAIL_LINE_MAX_LENGTH = 400;
export const WORKTREE_SETUP_ERROR_MAX_LENGTH = 1000;

export const WorktreeSetupStageId = Schema.Literals([
  "check-project",
  "fetch",
  "checkout",
  "submodules",
  "setup-script",
  "agent",
]);
export type WorktreeSetupStageId = typeof WorktreeSetupStageId.Type;

export const WorktreeSetupStageStatus = Schema.Literals([
  "pending",
  "running",
  "done",
  "skipped",
  "warning",
  "failed",
]);
export type WorktreeSetupStageStatus = typeof WorktreeSetupStageStatus.Type;

export const WorktreeSetupStage = Schema.Struct({
  id: WorktreeSetupStageId,
  status: WorktreeSetupStageStatus,
  startedAt: Schema.NullOr(IsoDateTime),
  endedAt: Schema.NullOr(IsoDateTime),
  percent: Schema.NullOr(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100 }))),
  detail: Schema.NullOr(Schema.String.check(Schema.isMaxLength(WORKTREE_SETUP_DETAIL_MAX_LENGTH))),
  tail: Schema.Array(Schema.String.check(Schema.isMaxLength(WORKTREE_SETUP_TAIL_LINE_MAX_LENGTH))),
});
export type WorktreeSetupStage = typeof WorktreeSetupStage.Type;

export const WorktreeCopyFile = Schema.Struct({
  /** From the top of the repository. A folder ends in "/". */
  path: Schema.String,
  /** Null for what can never come along, such as a link to a folder elsewhere. */
  bytes: Schema.NullOr(NonNegativeInt),
});
export type WorktreeCopyFile = typeof WorktreeCopyFile.Type;

export const WorktreeSetupPhase = Schema.Literals(["running", "done", "failed", "cancelled"]);
export type WorktreeSetupPhase = typeof WorktreeSetupPhase.Type;

export const WorktreeSetupSnapshot = Schema.Struct({
  threadId: ThreadId,
  phase: WorktreeSetupPhase,
  startedAt: IsoDateTime,
  endedAt: Schema.NullOr(IsoDateTime),
  branch: Schema.NullOr(GitRefName),
  baseRef: Schema.NullOr(GitRefName),
  worktreePath: Schema.NullOr(TrimmedNonEmptyString),
  setupScript: Schema.NullOr(
    Schema.Struct({
      name: TrimmedNonEmptyString,
      command: TrimmedNonEmptyString,
      terminalId: TrimmedNonEmptyString,
    }),
  ),
  stages: Schema.Array(WorktreeSetupStage),
  error: Schema.NullOr(Schema.String.check(Schema.isMaxLength(WORKTREE_SETUP_ERROR_MAX_LENGTH))),
  sequence: NonNegativeInt,
  // Orders snapshots only within one attempt; sequences can restart across attempts.
  attemptId: Schema.optionalKey(TrimmedNonEmptyString),
  /** How many entries of the project's `.worktreeinclude` came along. */
  copiedFiles: Schema.optionalKey(NonNegativeInt),
  /** Entries that stayed behind. One with a size comes along after a yes. */
  leftOutFiles: Schema.optionalKey(Schema.Array(WorktreeCopyFile)),
  /** Ignored files the project could bring into new copies, asked once after a failed start. */
  copyOffer: Schema.optionalKey(Schema.Array(WorktreeCopyFile)),
});
export type WorktreeSetupSnapshot = typeof WorktreeSetupSnapshot.Type;

export const WorktreeSetupSubscribeInput = Schema.Struct({
  threadId: ThreadId,
  // Older subscribers reject the entire snapshot if it contains an unknown stage.
  includeProjectCheck: Schema.optionalKey(Schema.Boolean),
});
export type WorktreeSetupSubscribeInput = typeof WorktreeSetupSubscribeInput.Type;

export const WorktreeSetupStreamEvent = Schema.NullOr(WorktreeSetupSnapshot);
export type WorktreeSetupStreamEvent = typeof WorktreeSetupStreamEvent.Type;

export const WorktreeSetupCancelInput = Schema.Struct({
  threadId: ThreadId,
});
export type WorktreeSetupCancelInput = typeof WorktreeSetupCancelInput.Type;

export const WorktreeSetupCancelResult = Schema.Struct({
  cancelled: Schema.Boolean,
});
export type WorktreeSetupCancelResult = typeof WorktreeSetupCancelResult.Type;

/** Answers the offer, or brings folders along that were too large to copy without a question. */
export const WorktreeSetupCopyFilesInput = Schema.Struct({
  threadId: ThreadId,
  /** From `copyOffer`. Empty with no folders means "not now" and ends the offer for this project. */
  files: Schema.Array(Schema.String).check(Schema.isMaxLength(100)),
  /** From `leftOutFiles`. */
  folders: Schema.Array(Schema.String).check(Schema.isMaxLength(100)),
});
export type WorktreeSetupCopyFilesInput = typeof WorktreeSetupCopyFilesInput.Type;

export const WorktreeSetupCopyFilesResult = Schema.Struct({ copied: NonNegativeInt });
export type WorktreeSetupCopyFilesResult = typeof WorktreeSetupCopyFilesResult.Type;

export class WorktreeSetupCopyFilesError extends Schema.TaggedError<WorktreeSetupCopyFilesError>()(
  "WorktreeSetupCopyFilesError",
  { reason: Schema.Literals(["gone", "failed"]) },
) {
  override get message(): string {
    return this.reason === "gone"
      ? "This folder copy is no longer being set up."
      : "Could not copy the files.";
  }
}

export const WORKTREE_SETUP_STAGE_ORDER: ReadonlyArray<WorktreeSetupStageId> = [
  "fetch",
  "checkout",
  "submodules",
  "setup-script",
  "agent",
];

export function pendingWorktreeSetupStage(id: WorktreeSetupStageId): WorktreeSetupStage {
  return {
    id,
    status: "pending",
    startedAt: null,
    endedAt: null,
    percent: null,
    detail: null,
    tail: [],
  };
}

export function worktreeSetupStageLabel(id: WorktreeSetupStageId): string {
  switch (id) {
    case "check-project":
      return "Check project and base branch";
    case "fetch":
      return "Fetch base branch";
    case "checkout":
      return "Check out files";
    case "submodules":
      return "Init submodules";
    case "setup-script":
      return "Run setup script";
    case "agent":
      return "Start agent";
  }
}
