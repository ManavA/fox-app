import * as Schema from "effect/Schema";

import { ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ProviderInstanceId } from "./providerInstance.ts";

/** The agent that plays recorded runs. It is on only for the sample project. */
export const EXAMPLE_AGENT_INSTANCE_ID = ProviderInstanceId.make("foxExample");

/** What the example agent can play. Each one is a model of it. */
export const ExampleRun = Schema.Literals(["fix", "note"]);
export type ExampleRun = typeof ExampleRun.Type;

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
});
export type SampleProject = typeof SampleProject.Type;

export const SampleProjectStatus = Schema.Struct({
  sample: Schema.NullOr(SampleProject),
  /** Where the sample is made when no folder is chosen. */
  parentPath: TrimmedNonEmptyString,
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
});
export type SampleProjectRemoveResult = typeof SampleProjectRemoveResult.Type;

export class SampleProjectError extends Schema.TaggedError<SampleProjectError>()(
  "SampleProjectError",
  {
    reason: Schema.Literals(["no-permission", "no-parent", "failed"]),
    folder: Schema.String,
  },
) {
  override get message(): string {
    return `The sample project in ${this.folder} could not be changed (${this.reason}).`;
  }
}
