// What Commander may say when it starts work: names instead of IDs, and only what matters.
import {
  PlanWorkflowStep,
  WorkflowPlan,
  type PlanBody,
  isWorkflowPlan,
} from "@t3tools/contracts/commander";
import type { ServerProvider } from "@t3tools/contracts/server";
import { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { isAutomaticModel } from "@t3tools/shared/model";
import * as Schema from "effect/Schema";

const Name = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(400));

export const PlanRequestStep = Schema.Struct({
  name: PlanWorkflowStep.fields.name,
  task: PlanWorkflowStep.fields.task,
  /** Name, folder or ID. Only needed when Fox has more than one project. */
  project: Schema.optionalKey(Name),
  id: Schema.optionalKey(PlanWorkflowStep.fields.id),
  branch: Schema.optionalKey(PlanWorkflowStep.fields.branch),
  agent: Schema.optionalKey(Schema.Struct({ instanceId: Name, model: Schema.optionalKey(Name) })),
  mode: Schema.optionalKey(RuntimeMode),
  prepare: PlanWorkflowStep.fields.prepare,
  checks: Schema.optionalKey(PlanWorkflowStep.fields.checks),
  env: PlanWorkflowStep.fields.env,
});
export type PlanRequestStep = typeof PlanRequestStep.Type;

export const PlanRequest = Schema.Struct({
  title: WorkflowPlan.fields.title,
  order: Schema.optionalKey(WorkflowPlan.fields.order),
  trigger: WorkflowPlan.fields.trigger,
  steps: Schema.Array(PlanRequestStep).check(Schema.isMinLength(1), Schema.isMaxLength(12)),
  limits: Schema.optionalKey(WorkflowPlan.fields.limits),
});
export type PlanRequest = typeof PlanRequest.Type;

export const DEFAULT_LIMITS = { atOnce: 4, minutes: 60, runsPerDay: 24 } as const;

const widths = RuntimeMode.literals;
/** Permission modes from the narrowest to the widest. */
const order: ReadonlyArray<RuntimeMode> = [
  "approval-required",
  "auto-accept-edits",
  "auto",
  "full-access",
];
export const narrower = (one: RuntimeMode, other: RuntimeMode): RuntimeMode =>
  order.indexOf(one) <= order.indexOf(other) ? one : other;

/** The widest mode this agent has that is no wider than the chat's. */
export const modeWithin = (
  wanted: RuntimeMode | undefined,
  most: RuntimeMode,
  supported: ReadonlyArray<RuntimeMode> = widths,
): RuntimeMode | undefined => {
  const limit = order.indexOf(wanted === undefined ? most : narrower(wanted, most));
  return order.slice(0, limit + 1).findLast((mode) => supported.includes(mode));
};

/** The body with no more rights than the chat that asks for it, or nothing when it is so already. */
export const narrowedBody = (body: PlanBody, most: RuntimeMode): PlanBody | undefined => {
  const isWide = (mode: RuntimeMode) => narrower(mode, most) !== mode;
  if (!isWorkflowPlan(body)) return isWide(body.mode) ? { ...body, mode: most } : undefined;
  return body.steps.some(({ mode }) => isWide(mode))
    ? { ...body, steps: body.steps.map((step) => ({ ...step, mode: narrower(step.mode, most) })) }
    : undefined;
};

export const stepIds = (steps: ReadonlyArray<PlanRequestStep>): ReadonlyArray<string> => {
  const used = new Set(steps.flatMap(({ id }) => (id === undefined ? [] : [id])));
  return steps.map(({ id, name }, index) => {
    if (id !== undefined) return id;
    const slug = name
      .toLowerCase()
      .replaceAll(/[^a-z0-9]+/gu, "-")
      .replaceAll(/^-+|-+$/gu, "")
      .slice(0, 40);
    let found = slug === "" ? `step-${index + 1}` : slug;
    while (used.has(found)) found = `${found}-${index + 1}`;
    used.add(found);
    return found;
  });
};

const same = (one: string | undefined, other: string) =>
  one !== undefined && one.trim().toLowerCase() === other.trim().toLowerCase();

/** The agent that a person or a model means by this name. */
export const providerNamed = (providers: ReadonlyArray<ServerProvider>, name: string) => {
  const ready = providers.filter(({ enabled, installed }) => enabled && installed);
  return (
    ready.find(({ instanceId }) => instanceId === name) ??
    ready.find(({ displayName }) => same(displayName, name)) ??
    ready.find(({ driver }) => same(driver, name))
  );
};
export const modelNamed = (provider: ServerProvider, name: string) => {
  const models = provider.models.filter(({ slug }) => !isAutomaticModel(slug));
  return models.find(({ slug }) => slug === name) ?? models.find((model) => same(model.name, name));
};
