import * as Schema from "effect/Schema";

import { ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ProviderInstanceId } from "./providerInstance.ts";

/** The agent that plays recorded runs. It is on only for the sample project. */
export const EXAMPLE_AGENT_INSTANCE_ID = ProviderInstanceId.make("foxExample");

/** What the example agent can play. Each one is a model of it. */
export const ExampleRun = Schema.Literals(["fix", "note", "plan"]);
export type ExampleRun = typeof ExampleRun.Type;
/** The run that carries a change of one sample project into another. */
export const PLAN_RUN = "plan" satisfies ExampleRun;

/** What a person sees in their own language: the messages of the tour, and the answer to any other. */
export const ExampleWords = Schema.Struct({
  fix: TrimmedNonEmptyString,
  note: TrimmedNonEmptyString,
  other: TrimmedNonEmptyString,
});
export type ExampleWords = typeof ExampleWords.Type;

export const SampleProject = Schema.Struct({
  projectId: ProjectId,
  workspaceRoot: TrimmedNonEmptyString,
  /** False when this computer has no Git, so there are no changes to look at. */
  hasGit: Schema.Boolean,
  /** True when the planted error is gone, so a new walk needs it back. */
  isFixed: Schema.optionalKey(Schema.Boolean),
});
export type SampleProject = typeof SampleProject.Type;

export const SampleProjectStatus = Schema.Struct({
  sample: Schema.NullOr(SampleProject),
  /** Where the sample is made when no folder is chosen. */
  parentPath: TrimmedNonEmptyString,
  /** True when the projects of the sample plan are there, or a part of them. */
  hasPlan: Schema.optionalKey(Schema.Boolean),
});
export type SampleProjectStatus = typeof SampleProjectStatus.Type;

export const SampleProjectCreateInput = Schema.Struct({
  parentPath: Schema.optionalKey(TrimmedNonEmptyString),
  /** Adds the example agent, for a computer without a ready agent. */
  withExample: Schema.optionalKey(Schema.Boolean),
  exampleWords: Schema.optionalKey(ExampleWords),
  /** Writes the file with the planted error again, in a sample that exists. */
  putErrorBack: Schema.optionalKey(Schema.Boolean),
});
export type SampleProjectCreateInput = typeof SampleProjectCreateInput.Type;

export const SampleProjectRemoveResult = Schema.Struct({
  /** Null when there was no sample. */
  projectId: Schema.NullOr(ProjectId),
  /** Null once the folder is gone too. */
  keptFolder: Schema.NullOr(TrimmedNonEmptyString),
  /** Every folder that stays, because it has files or commits that Fox did not make. */
  keptFolders: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
});
export type SampleProjectRemoveResult = typeof SampleProjectRemoveResult.Type;

export const SamplePlanInput = Schema.Struct({
  /** What the plan says, in the language of the person. */
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(120)),
  task: TrimmedNonEmptyString.check(Schema.isMaxLength(8_000)),
  exampleWords: Schema.optionalKey(ExampleWords),
  /** Commits one more change in the first project, which starts the plan when it is on. */
  change: Schema.optionalKey(Schema.Boolean),
});
export type SamplePlanInput = typeof SamplePlanInput.Type;

export const SamplePlanMade = Schema.Struct({ planId: TrimmedNonEmptyString });
export type SamplePlanMade = typeof SamplePlanMade.Type;

export class SampleProjectError extends Schema.TaggedError<SampleProjectError>()(
  "SampleProjectError",
  {
    reason: Schema.Literals(["no-permission", "no-parent", "prices-in-use", "failed"]),
    folder: Schema.String,
    detail: Schema.optionalKey(Schema.String),
  },
) {
  override get message(): string {
    return `The sample project in ${this.folder} could not be changed (${this.reason}).`;
  }
}
