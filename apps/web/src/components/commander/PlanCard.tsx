import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  isPlanAppOpen,
  isWorkflowPlan,
  type Plan,
  type PlanAction,
  type PlanAppResult,
  type PlanAppStatus,
  type PlanList,
  type PlanRun,
  type WorkflowPlan,
} from "@t3tools/contracts/commander";
import { goalCheckName } from "@t3tools/client-runtime/state/goals";
import {
  planNeedsApproval,
  planPassed,
  planResults,
  planProblem,
  planView,
  type PlanView,
} from "@t3tools/client-runtime/state/plans";
import type { GoalCheckResult } from "@t3tools/contracts/goal";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { useAtomValue } from "@effect/atom-react";
import { T, useGT, useMessages } from "gt-react";
import { ChevronRightIcon, WaypointsIcon } from "lucide-react";
import { useId, useState, type ReactNode } from "react";

import { cn } from "~/lib/utils";
import { useProjects } from "../../state/entities";
import { providersIgnoringCheckedAtAtom } from "../../state/server";
import { runtimeModeConfig } from "../chat/runtimeModeConfig";
import { GoalAgent } from "../goal/GoalAgent";
import { CheckResult } from "../goal/GoalLine";
import { useGoalLabels } from "../goal/goalLabels";
import { Button, InlineButton } from "../ui/button";
import { usePlanLabels } from "./planLabels";

const VIEW_TONES: Partial<Record<PlanView, string>> = {
  on: "text-success-foreground",
  blocked: "text-warning-foreground",
  paused: "text-warning-foreground",
};
const STATUS_TONES: Partial<Record<PlanAppStatus, string>> = {
  passed: "text-success-foreground",
  unchanged: "text-success-foreground",
  "passed-tests-changed": "text-warning-foreground",
  failed: "text-destructive-foreground",
  "not-checked": "text-warning-foreground",
  "not-finished": "text-warning-foreground",
  unreachable: "text-warning-foreground",
};

export function PlanCard({
  environmentId,
  plan,
  workflows,
  mayApprove,
  ask,
  onAsk,
  canAct,
  startsOpen = true,
  embedded = false,
  busy = false,
  error = null,
  onAction,
  onTurnOnWorkflows,
  onChange,
  onOpenThread,
}: {
  readonly environmentId: EnvironmentId;
  readonly plan: Plan;
  /** Whether workflows, which carry plans out, are on. */
  readonly workflows: boolean;
  /** Whether Fox knows this app to be the person's, so its yes counts. */
  readonly mayApprove: boolean;
  /** Whether this app can ask to become one, or has asked. */
  readonly ask?: PlanList["ask"];
  readonly canAct: boolean;
  /** Whether a draft shows its text at once. */
  readonly startsOpen?: boolean;
  readonly embedded?: boolean;
  readonly busy?: boolean;
  readonly error?: string | null;
  readonly onAsk?: (() => void) | undefined;
  readonly onAction: (action: PlanAction["action"]) => void;
  /** Absent when somebody else decides it. */
  readonly onTurnOnWorkflows?: (() => void) | undefined;
  readonly onChange?: (() => void) | undefined;
  readonly onOpenThread: (threadId: ThreadId) => void;
}) {
  const gt = useGT();
  const labels = usePlanLabels();
  const view = planView(plan, workflows);
  const run = plan.runs[0];
  const results = planResults(plan);
  const [expanded, setExpanded] = useState(startsOpen && (view === "draft" || plan.asks === true));
  const open = embedded || expanded;
  const panelId = useId();
  const going = run !== undefined && run.state !== "ended";
  const { body } = plan;
  const workflow = isWorkflowPlan(body) ? body : undefined;
  const manual = workflow !== undefined && (workflow.trigger?.kind ?? "manual") === "manual";
  const runningApps =
    run?.state === "running" && workflows
      ? run.apps.filter(({ status }) => status !== "waiting" && isPlanAppOpen(status))
      : [];
  const current = runningApps.length === 1 ? runningApps[0] : undefined;
  const next = going && workflows ? run.apps.find(({ status }) => status === "waiting") : undefined;
  const hasRunProgress = runningApps.length > 0 || next !== undefined;
  const currentStatus = current === undefined ? undefined : labels.statuses[current.status];
  const progress =
    current !== undefined && currentStatus !== undefined
      ? workflow === undefined && run?.version === plan.version && plan.body.limits.atOnce === 1
        ? gt`Project ${{ position: run.apps.indexOf(current) + 1 }} of ${{ total: run.apps.length }} · ${{ project: current.name }} · ${{ status: currentStatus }}`
        : gt`${{ project: current.name }} · ${{ status: currentStatus }}`
      : runningApps.length > 1 && workflow === undefined
        ? gt`${{ count: runningApps.length }} projects active`
        : plan.asks === true && !going
          ? gt`Needs your answer`
          : labels.views[view];
  const summary =
    next === undefined ? progress : gt`${{ progress }} · Next: ${{ project: next.name }}`;
  return (
    <section
      aria-label={gt`Plan`}
      data-plan-view={view}
      data-plan-id={plan.planId}
      data-tour="plan"
      className="mx-auto w-full max-w-(--chat-content-max-width) px-1 pb-2 text-xs text-muted-foreground"
    >
      {embedded ? (
        <p dir="auto" className="px-2 py-1 font-medium text-foreground">
          {body.title}
        </p>
      ) : (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panelId}
          data-tour="plan-head"
          onClick={() => setExpanded(!expanded)}
          className="flex min-h-8 w-full min-w-0 items-center gap-2 rounded-md px-1 text-start hover:bg-muted pointer-coarse:min-h-11"
        >
          <WaypointsIcon aria-hidden className="size-3.5 shrink-0" />
          <span
            dir="auto"
            className={cn(
              "min-w-0 flex-1 truncate text-foreground",
              hasRunProgress && !open && "max-sm:sr-only",
            )}
          >
            {body.title}
          </span>
          <span
            role="status"
            dir="auto"
            className={cn(
              "min-w-0 max-w-[75%] truncate tabular-nums",
              hasRunProgress && (open ? "max-sm:sr-only" : "max-sm:max-w-none max-sm:flex-1"),
              VIEW_TONES[view],
            )}
          >
            {summary}
          </span>
          {run?.state !== "ended" ? null : (
            <span className="shrink-0 tabular-nums max-sm:sr-only">
              {workflow
                ? gt`${{ passed: planPassed(results) }} of ${{ projects: results.length }} done`
                : gt`${{ passed: planPassed(results) }} of ${{ projects: results.length }} passed`}
            </span>
          )}
          <ChevronRightIcon
            aria-hidden
            className={cn("size-3 shrink-0 rtl:rotate-180", open && "rotate-90 rtl:rotate-90")}
          />
        </button>
      )}
      {error === null ? null : (
        <p role="alert" className="px-1 pt-1 wrap-anywhere text-destructive-foreground">
          {error}
        </p>
      )}
      <div id={panelId} hidden={!open} className="mt-1 space-y-4 rounded-md bg-card p-4">
        {open ? (
          <>
            <PlanNotes plan={plan} />
            <PlanText environmentId={environmentId} plan={plan} />
            {run === undefined ? null : (
              <PlanRunResults
                run={run}
                results={results}
                steps={run.version === plan.version ? workflow?.steps : undefined}
                onOpenThread={onOpenThread}
              />
            )}
            {canAct ? (
              <div className="space-y-2">
                {mayApprove ? null : ask === "possible" ? (
                  <div className="space-y-2">
                    <p>
                      <T>
                        Fox does not know that this app is yours, because an agent can connect one
                        too. To try and turn on plans here, press Ask for permission. Then choose
                        Allow in the Fox window on the computer itself.
                      </T>
                    </p>
                    <Button size="sm" variant="outline" disabled={busy} onClick={onAsk}>
                      <T>Ask for permission</T>
                    </Button>
                  </div>
                ) : ask === "sent" ? (
                  <p role="status">
                    <T>
                      Now open Workflows in the Fox window on the computer itself and choose Allow.
                    </T>
                  </p>
                ) : (
                  <p>
                    <T>
                      This app cannot try plans or turn them on. Use the Fox window on the computer
                      itself.
                    </T>
                  </p>
                )}
                {workflows ? null : onTurnOnWorkflows === undefined ? (
                  <p>
                    <T>Workflows are off on this computer, so plans cannot run.</T>
                  </p>
                ) : (
                  <p className="flex flex-wrap items-center gap-2">
                    <span>
                      <T>Plans need Workflows, which are off.</T>
                    </span>
                    <InlineButton
                      data-tour="plan-workflows"
                      disabled={busy}
                      onClick={onTurnOnWorkflows}
                    >
                      <T>Turn on Workflows</T>
                    </InlineButton>
                  </p>
                )}
                <div className="flex flex-wrap gap-2">
                  {mayApprove ? (
                    <>
                      {manual ? (
                        going ? null : (
                          <Button
                            data-tour="plan-on"
                            size="sm"
                            disabled={busy || !workflows}
                            onClick={() => onAction("start")}
                          >
                            {run?.version === plan.version ? <T>Run again</T> : <T>Start</T>}
                          </Button>
                        )
                      ) : planNeedsApproval(plan) || plan.state !== "on" ? (
                        <Button
                          data-tour="plan-on"
                          size="sm"
                          disabled={busy || !workflows}
                          onClick={() => onAction("turn-on")}
                        >
                          <T context="verb, turns a plan on">Turn on</T>
                        </Button>
                      ) : null}
                      {manual ? null : (
                        <Button
                          data-tour="plan-try"
                          size="sm"
                          variant="outline"
                          disabled={busy || !workflows || going}
                          onClick={() => onAction("try")}
                        >
                          <T context="verb, runs a plan one time as a trial">Try once</T>
                        </Button>
                      )}
                    </>
                  ) : null}
                  {onChange === undefined ? null : (
                    <Button size="sm" variant="outline" disabled={busy} onClick={onChange}>
                      {workflow ? <T>Edit</T> : <T context="verb, changes a plan">Change</T>}
                    </Button>
                  )}
                  {(plan.state === "on" && !manual) || going ? (
                    <Button
                      data-tour={plan.state === "on" ? "plan-off" : undefined}
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() => onAction("turn-off")}
                    >
                      {plan.state === "on" && !manual ? (
                        <T context="verb, turns a plan off">Turn off</T>
                      ) : (
                        <T context="verb, stops a running trial">Stop</T>
                      )}
                    </Button>
                  ) : mayApprove ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => onAction("remove")}
                    >
                      <T context="verb, removes a plan">Remove</T>
                    </Button>
                  ) : null}
                </div>
              </div>
            ) : null}
          </>
        ) : null}
      </div>
    </section>
  );
}

function PlanNotes({ plan }: { readonly plan: Plan }) {
  const gt = useGT();
  const problem = planProblem(plan);
  const branch = isWorkflowPlan(plan.body)
    ? plan.body.trigger?.kind === "change"
      ? plan.body.trigger.branch
      : undefined
    : plan.body.when.branch;
  const notes = [
    plan.state === "on" && plan.approved !== null && plan.approved.version !== plan.version
      ? gt`Version ${{ approved: plan.approved.version }} goes on until you turn on this version.`
      : null,
    plan.state === "paused"
      ? gt`Paused, because the same check failed in two runs. Turn it on again to go on with newer changes.`
      : null,
    problem === "no-branch" && branch !== undefined
      ? gt`The branch ${{ branch }} is gone. Fox looks again each minute.`
      : problem === "moved"
        ? gt`The project whose branch starts the plan has another folder now. Turn the plan on again to use it.`
        : problem !== null && branch !== undefined
          ? gt`Fox cannot read the branch ${{ branch }} now. It tries again each minute.`
          : null,
    plan.state === "on" && plan.look?.held === true
      ? gt`A change waits, because the runs of the last 24 hours are used up.`
      : null,
  ].filter((note) => note !== null);
  return notes.length === 0 ? null : (
    <div className="text-warning-foreground">
      {notes.map((note) => (
        <p key={note}>{note}</p>
      ))}
    </div>
  );
}

function PlanText({
  environmentId,
  plan,
}: {
  readonly environmentId: EnvironmentId;
  readonly plan: Plan;
}) {
  const gt = useGT();
  const m = useMessages();
  const projects = useProjects();
  const { body } = plan;
  if (isWorkflowPlan(body)) return <WorkflowPlanText environmentId={environmentId} body={body} />;
  const library =
    projects.find(
      (project) => project.environmentId === environmentId && project.id === body.when.project,
    )?.title ?? body.when.project;
  const values = { branch: body.when.branch, project: library };
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 max-sm:grid-cols-1 max-sm:gap-y-1">
      <Line term={gt({ context: "label, when a plan starts" })`When`}>
        {body.when.commits === "pushed"
          ? gt`New commits are pushed to ${{ branch: values.branch }} of ${{ project: values.project }}`
          : gt`New commits are on ${{ branch: values.branch }} in the folder of ${{ project: values.project }}`}
        <Folder path={body.when.folder} />
      </Line>
      <Line term={gt({ context: "label, what the agent does" })`Task`}>
        <span dir="auto" className="whitespace-pre-wrap wrap-anywhere">
          {body.task}
        </span>
      </Line>
      <Line term={gt`Projects`}>
        <ul className="space-y-2">
          {body.apps.map((app) => (
            <li key={app.project}>
              <span dir="auto">{app.name}</span>
              <Folder path={app.folder ?? app.project} />
              <ul className="text-muted-foreground">
                {[...(app.prepare === undefined ? [] : [app.prepare]), ...app.checks].map(
                  (command) => (
                    <li key={command} dir="ltr" className="font-mono wrap-anywhere">
                      {command}
                    </li>
                  ),
                )}
                {app.env === undefined || app.env.length === 0 ? null : (
                  <li className="wrap-anywhere">
                    {gt`May read ${{ variables: app.env.join(", ") }}`}
                  </li>
                )}
                {app.note === undefined ? null : (
                  <li dir="auto" className="whitespace-pre-wrap wrap-anywhere">
                    {app.note}
                  </li>
                )}
              </ul>
            </li>
          ))}
        </ul>
      </Line>
      <Line term={gt`Agent`}>
        <span className="flex flex-wrap items-center gap-x-2">
          <GoalAgent
            environmentId={environmentId}
            name={`${body.agent.instanceId} ${body.agent.model}`}
          />
          <AgentOptions environmentId={environmentId} agent={body.agent} />
          <span aria-hidden>·</span>
          <span>{m(runtimeModeConfig[body.mode].label)}</span>
        </span>
      </Line>
      <Line term={gt({ context: "label, upper bounds of a plan" })`Limits`}>
        {gt`${{ atOnce: body.limits.atOnce }} at a time, ${{ minutes: body.limits.minutes }} min per project, ${{ runs: body.limits.runsPerDay }} runs in 24 hours`}
      </Line>
      <Line term={gt`Result`}>
        <T>
          Each project gets its own folder copy. Fox runs the commands above on the agent's commit.
          You add the results yourself.
        </T>
      </Line>
    </dl>
  );
}

function Folder({ path }: { readonly path: string | undefined }) {
  return path === undefined ? null : (
    <span dir="ltr" className="block font-mono wrap-anywhere text-muted-foreground">
      {path}
    </span>
  );
}

function WorkflowPlanText({
  environmentId,
  body,
}: {
  environmentId: EnvironmentId;
  body: WorkflowPlan;
}) {
  const gt = useGT();
  const m = useMessages();
  const projects = useProjects();
  const trigger = body.trigger;
  const project =
    trigger?.kind === "change"
      ? (projects.find(
          (item) => item.environmentId === environmentId && item.id === trigger.project,
        )?.title ?? trigger.project)
      : undefined;
  const when =
    trigger?.kind === "interval"
      ? gt`Every ${{ minutes: trigger.minutes }} min`
      : trigger?.kind === "at"
        ? new Date(trigger.at).toLocaleString()
        : trigger?.kind === "change" && project !== undefined
          ? trigger.commits === "pushed"
            ? gt`New commits are pushed to ${{ branch: trigger.branch }} of ${{ project }}`
            : gt`New commits are on ${{ branch: trigger.branch }} in the folder of ${{ project }}`
          : trigger?.kind === "daily"
            ? trigger.timeZone === undefined
              ? gt`Daily at ${{ time: trigger.time }}`
              : gt`Daily at ${{ time: trigger.time }} ${{ zone: trigger.timeZone }}`
            : gt`By hand`;
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 max-sm:grid-cols-1 max-sm:gap-y-1">
      <Line term={gt({ context: "label, when a plan starts" })`When`}>
        {when}
        {trigger?.kind === "change" ? <Folder path={trigger.folder} /> : null}
      </Line>
      <Line term={body.order === "parallel" ? gt`Side by side` : gt`In order`}>
        <ol className="space-y-2">
          {body.steps.map((step) => (
            <li key={step.id}>
              <p dir="auto" className="whitespace-pre-wrap wrap-anywhere">
                {step.task}
              </p>
              <span dir="auto">
                {step.name} · {step.branch}
              </span>
              <Folder path={step.folder} />
              <div className="flex flex-wrap items-center gap-x-2">
                <GoalAgent
                  environmentId={environmentId}
                  name={`${step.agent.instanceId} ${step.agent.model}`}
                />
                <AgentOptions environmentId={environmentId} agent={step.agent} />
                <span>
                  {step.mode === "auto-accept-edits"
                    ? gt`Accept edits`
                    : step.mode === "auto"
                      ? gt`Automatic`
                      : m(runtimeModeConfig[step.mode].label)}
                </span>
              </div>
              <ul className="text-muted-foreground">
                <li dir="ltr" className="font-mono wrap-anywhere whitespace-pre-wrap">
                  {[...(step.prepare === undefined ? [] : [step.prepare]), ...step.checks].join(
                    "\n",
                  )}
                </li>
                {step.env?.length ? (
                  <li>{gt`May read ${{ variables: step.env.join(", ") }}`}</li>
                ) : null}
              </ul>
            </li>
          ))}
        </ol>
      </Line>
      <Line term={gt({ context: "label, upper bounds of a plan" })`Limits`}>
        {gt`${{ atOnce: body.limits.atOnce }} at a time, ${{ minutes: body.limits.minutes }} min per step, ${{ runs: body.limits.runsPerDay }} runs in 24 hours`}
      </Line>
    </dl>
  );
}

/** Each option is part of the yes, so one that Fox has no name for shows as it is. */
function AgentOptions({
  environmentId,
  agent,
}: {
  readonly environmentId: EnvironmentId;
  readonly agent: ModelSelection;
}) {
  const gt = useGT();
  const model = useAtomValue(providersIgnoringCheckedAtAtom(environmentId))
    .find(({ instanceId }) => instanceId === agent.instanceId)
    ?.models.find(({ slug }) => slug === agent.model);
  return agent.options?.map(({ id, value }) => {
    const known = model?.capabilities?.optionDescriptors?.find((option) => option.id === id);
    const shown =
      typeof value === "boolean"
        ? value
          ? gt({ context: "value of a model option" })`On`
          : gt({ context: "value of a model option" })`Off`
        : ((known?.type === "select"
            ? known.options.find((option) => option.id === value)?.label
            : undefined) ?? value);
    return (
      <span key={id}>
        <span aria-hidden>· </span>
        {known?.label ?? id}: {shown}
      </span>
    );
  });
}

function Line({ term, children }: { readonly term: string; readonly children: ReactNode }) {
  return (
    <>
      <dt>{term}</dt>
      <dd className="min-w-0 text-foreground max-sm:pb-2">{children}</dd>
    </>
  );
}

function PlanRunResults({
  run,
  results,
  steps,
  onOpenThread,
}: {
  readonly run: PlanRun;
  readonly results: ReadonlyArray<PlanAppResult>;
  readonly steps: WorkflowPlan["steps"] | undefined;
  readonly onOpenThread: (threadId: ThreadId) => void;
}) {
  const gt = useGT();
  const onlyChecks =
    steps === undefined &&
    run.kind === "try" &&
    run.state === "ended" &&
    results.length > 0 &&
    results.every(({ status, stepId }) => stepId === undefined && status === "unchanged");
  return (
    <div data-tour="plan-result" className="space-y-2">
      <h3 className="font-medium text-foreground">
        {run.kind === "try"
          ? gt({ context: "heading, results of a trial run" })`Trial`
          : gt({ context: "heading, results of the newest run" })`Last run`}
      </h3>
      {onlyChecks ? (
        <p>
          <T>The last change was there already, so only the checks were tried.</T>
        </p>
      ) : null}
      <ul className="space-y-1">
        {results.map((app) => (
          <li key={app.stepId ?? app.project}>
            <AppResult app={app} onOpenThread={onOpenThread} />
          </li>
        ))}
      </ul>
    </div>
  );
}

function AppResult({
  app,
  onOpenThread,
}: {
  readonly app: PlanAppResult;
  readonly onOpenThread: (threadId: ThreadId) => void;
}) {
  const labels = usePlanLabels();
  const gt = useGT();
  const status =
    app.stepId !== undefined &&
    app.before.length === 0 &&
    app.after.length === 0 &&
    (app.status === "passed" || app.status === "unchanged")
      ? gt`Done`
      : labels.statuses[app.status];
  const [open, setOpen] = useState(false);
  const { threadId } = app;
  return (
    <details open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="flex min-h-6 cursor-pointer list-none items-center gap-2 pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden">
        <ChevronRightIcon
          aria-hidden
          className={cn("size-3 shrink-0 rtl:rotate-180", open && "rotate-90 rtl:rotate-90")}
        />
        <span dir="auto" className="min-w-0 flex-1 wrap-anywhere text-foreground">
          {app.name}
        </span>
        <span className={cn("max-w-[60%] text-end", STATUS_TONES[app.status])}>{status}</span>
      </summary>
      {open ? (
        <div className="space-y-2 ps-5 pt-1 pb-2">
          {app.problem === null ? null : <p>{labels.problems[app.problem]}</p>}
          {app.detail === null ? null : (
            <p dir="auto" className="whitespace-pre-wrap wrap-anywhere">
              {app.detail}
            </p>
          )}
          {app.changedTests.length === 0 ? null : (
            <div className="text-warning-foreground">
              <h4 className="font-medium">
                <T>Changed tests or check settings</T>
              </h4>
              <ul>
                {app.changedTests.map((file) => (
                  <li key={file} dir="ltr" className="font-mono wrap-anywhere">
                    {file}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <Checks when="before" results={app.before} />
          <Checks when="after" results={app.after} />
          {threadId === null ? null : (
            <InlineButton onClick={() => onOpenThread(threadId)}>
              <T context="verb, opens the chat">Open chat</T>
            </InlineButton>
          )}
        </div>
      ) : null}
    </details>
  );
}

function Checks({
  when,
  results,
}: {
  readonly when: "before" | "after";
  readonly results: ReadonlyArray<GoalCheckResult>;
}) {
  const gt = useGT();
  const labels = useGoalLabels();
  if (results.length === 0) return null;
  return (
    <div>
      <h4>{when === "before" ? gt`Before the change` : gt`On the agent's commit`}</h4>
      <ul className="space-y-1">
        {results.map((result) => {
          const name = goalCheckName(result.check);
          return (
            <li key={name}>
              <CheckResult
                name={name}
                result={result}
                label={labels.results[result.status]}
                old={false}
              />
            </li>
          );
        })}
      </ul>
    </div>
  );
}
