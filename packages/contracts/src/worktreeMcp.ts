import * as Schema from "effect/Schema";

import { GitRefName, TrimmedNonEmptyString } from "./baseSchemas.ts";

/** Uses the managed worktree folder; handoff detaches the provider, ending this turn and resuming there next run. */
export const WorktreeMcpHandoffInput = Schema.Struct({
  branch: GitRefName,
  baseRef: Schema.optional(
    GitRefName.annotate({
      description: "Default: checked-out branch.",
    }),
  ),
  startFromOrigin: Schema.optional(
    Schema.Boolean.annotate({
      description:
        "True: fetch, start from the remote ref; check `startedFromOrigin`. Default: server setting.",
    }),
  ),
  runSetupScript: Schema.optional(
    Schema.Boolean.annotate({
      description: "Default true.",
    }),
  ),
});
export type WorktreeMcpHandoffInput = typeof WorktreeMcpHandoffInput.Type;

export const WorktreeMcpSetupScriptStatus = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("started"),
    scriptName: TrimmedNonEmptyString,
    terminalId: TrimmedNonEmptyString,
  }),
  Schema.Struct({
    status: Schema.Literal("no-script"),
  }),
  Schema.Struct({
    status: Schema.Literal("skipped"),
  }),
  Schema.Struct({
    status: Schema.Literal("failed"),
    detail: Schema.String,
  }),
]);
export type WorktreeMcpSetupScriptStatus = typeof WorktreeMcpSetupScriptStatus.Type;

export const WorktreeMcpContinuationStatus = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("scheduled"),
    delivery: Schema.Literals(["started", "queued", "steered", "restarted"]),
  }),
  Schema.Struct({
    status: Schema.Literal("skipped"),
  }),
  Schema.Struct({
    status: Schema.Literal("failed"),
    detail: Schema.String,
  }),
]);
export type WorktreeMcpContinuationStatus = typeof WorktreeMcpContinuationStatus.Type;

export const WorktreeMcpHandoffResult = Schema.Struct({
  worktreePath: TrimmedNonEmptyString,
  branch: GitRefName,
  baseRef: GitRefName,
  startedFromOrigin: Schema.Boolean,
  setupScript: WorktreeMcpSetupScriptStatus,
  continuation: WorktreeMcpContinuationStatus,
  note: Schema.String,
});
export type WorktreeMcpHandoffResult = typeof WorktreeMcpHandoffResult.Type;

export const WorktreeMcpStatusResult = Schema.Struct({
  attached: Schema.Boolean,
  worktreePath: Schema.NullOr(TrimmedNonEmptyString),
  branch: Schema.NullOr(GitRefName),
  projectWorkspaceRoot: TrimmedNonEmptyString,
  defaultStartFromOrigin: Schema.Boolean.annotate({
    description: "`startFromOrigin` default for `t3_worktree_handoff`.",
  }),
});
export type WorktreeMcpStatusResult = typeof WorktreeMcpStatusResult.Type;

export const WorktreeMcpCommitInput = Schema.Struct({
  message: TrimmedNonEmptyString.check(Schema.isMaxLength(20_000)).annotate({
    description: "First line: the subject.",
  }),
  paths: Schema.optional(
    Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(4_096)))
      .check(Schema.isMinLength(1), Schema.isMaxLength(2_000))
      .annotate({
        description: "Files or folders, from the worktree's top. Default: every changed file.",
      }),
  ),
});
export type WorktreeMcpCommitInput = typeof WorktreeMcpCommitInput.Type;

/** What Fox leaves out of a commit in a chat without Full access. */
export const CommitsLeftOut = {
  /** The repository's commit hooks that did not run. */
  hooksNotRun: Schema.optionalKey(Schema.Array(Schema.String)),
  /** The person signs commits; this one has no signature. */
  notSigned: Schema.optionalKey(Schema.Literal(true)),
};
export interface CommitsLeftOut {
  readonly hooksNotRun?: ReadonlyArray<string>;
  readonly notSigned?: true;
}

export const WorktreeMcpCommitResult = Schema.Struct({
  commit: Schema.String,
  branch: GitRefName,
  files: Schema.Int,
  /** The first of them. */
  fileNames: Schema.Array(Schema.String),
  ...CommitsLeftOut,
  note: Schema.optionalKey(Schema.String),
});
export type WorktreeMcpCommitResult = typeof WorktreeMcpCommitResult.Type;

export class WorktreeMcpFailure extends Schema.TaggedError<WorktreeMcpFailure>()(
  "WorktreeMcpFailure",
  {
    code: Schema.Literals([
      "capability_denied",
      "thread_not_found",
      "project_not_found",
      "already_in_worktree",
      "handoff_in_progress",
      "invalid_request",
      "operation_failed",
      "thread_credential_required",
    ]),
    message: Schema.String,
  },
) {}
