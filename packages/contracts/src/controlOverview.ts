import * as Schema from "effect/Schema";
import { ProjectId, ThreadId } from "./baseSchemas.ts";
import { WorkflowRunProgress } from "./workflow.ts";

export const ControlOverviewInput = Schema.Struct({
  projectId: Schema.optional(ProjectId),
  allProjects: Schema.optional(Schema.Boolean),
  limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 }))),
  cursor: Schema.optional(Schema.String.check(Schema.isMaxLength(160))),
});
export type ControlOverviewInput = typeof ControlOverviewInput.Type;

export const ControlOverviewItem = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(["thread", "queue", "plan", "scheduledTask", "pullRequest", "workflow"]),
  title: Schema.String,
  status: Schema.String,
  updatedAt: Schema.String,
  projectId: Schema.optional(ProjectId),
  threadId: Schema.optional(ThreadId),
  link: Schema.optional(Schema.String),
  detail: Schema.optional(Schema.String),
  nextAt: Schema.optional(Schema.String),
  progress: Schema.optional(WorkflowRunProgress),
});
export type ControlOverviewItem = typeof ControlOverviewItem.Type;

const Section = Schema.Struct({
  total: Schema.Int,
  items: Schema.Array(ControlOverviewItem),
});

export const ControlOverviewSections = Schema.Struct({
  running: Section,
  needsPerson: Section,
  finished: Section,
  upcoming: Section,
  pullRequests: Section,
  pausedWorkflows: Section,
});
export type ControlOverviewSection = keyof typeof ControlOverviewSections.fields;

export const ControlOverviewResult = Schema.Struct({
  cursor: Schema.String,
  changed: Schema.Boolean,
  changedSections: Schema.Array(
    Schema.Literals([
      "running",
      "needsPerson",
      "finished",
      "upcoming",
      "pullRequests",
      "pausedWorkflows",
    ]),
  ),
  sections: ControlOverviewSections,
});
export type ControlOverviewResult = typeof ControlOverviewResult.Type;
