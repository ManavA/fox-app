import { foxCallersPrompt, foxVerdictReason } from "@t3tools/client-runtime/state/fox";
import type { FoxReadyResult } from "@t3tools/contracts/fox";
import { part, plural, T, useGT, Var } from "gt-react";
import { type ReactNode } from "react";
import { useEffect, useRef } from "react";
import { useStableCallback } from "../../hooks/useStableCallback";
import { useThreadGoals } from "../goal/threadGoals";

import { openChangesByImportance } from "../../diffPanelStore";
import { useEnvironmentSupportsReviewOrder } from "../../state/entities";
import { filesystemEnvironment } from "../../state/filesystem";
import { RelativeTime } from "../RelativeTime";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { FoxLimits } from "./FoxLimits";
import { FoxLocation } from "./FoxLocation";
import { FoxNotice, FoxQueryProblem } from "./FoxNotice";
import { FoxRadarSection } from "./FoxRadarSection";
import { FoxRefreshButton } from "./FoxRefreshButton";
import { FoxAskAgent, FoxSection } from "./FoxSection";
import { foxTarget, type FoxWorkspace } from "./foxWorkspace";
import { PageChangesSection } from "../pageChanges/PageChangesRow";
import { useReadyChecks } from "./runReadyChecks";
import { useFoxQuery } from "./useFoxQuery";

export function FoxReadyView({ workspace }: { readonly workspace: FoxWorkspace }) {
  const gt = useGT();
  const { threadRef, project, worktreePath } = workspace;
  const query = useFoxQuery(workspace, (fresh) =>
    filesystemEnvironment.foxReady(foxTarget(workspace, fresh)),
  );
  const ready = query.data;
  const reviewsByImportance = useEnvironmentSupportsReviewOrder(threadRef.environmentId);
  const overlaps = ready !== null && ready.radar.rows.length > 0;
  const radar = useFoxQuery(workspace, (fresh) =>
    overlaps ? filesystemEnvironment.foxRadar(foxTarget(workspace, fresh)) : null,
  );
  const refresh = () => {
    query.refresh();
    if (overlaps) radar.refresh();
  };
  const files = useThreadGoals(threadRef.environmentId, threadRef.threadId).data?.files ?? null;
  const filesAtAnswer = useRef(files);
  const refreshStable = useStableCallback(refresh);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- an answer about older files is asked again
  useEffect(() => {
    if (filesAtAnswer.current !== null && files !== null && files !== filesAtAnswer.current)
      refreshStable();
    if (files !== null) filesAtAnswer.current = files;
  }, [files, refreshStable]);
  const refreshButton = <FoxRefreshButton isPending={query.isPending} onRefresh={refresh} />;

  const pages = workspace.threadId === null ? null : <PageChangesSection threadRef={threadRef} />;

  if (query.failure !== null || query.error !== null || ready === null) {
    return (
      <div className="flex flex-col gap-4">
        {query.error !== null ? (
          <FoxQueryProblem
            environmentId={threadRef.environmentId}
            projectId={project.id}
            worktreePath={worktreePath}
            failure={query.failure}
            error={query.error}
            onRetry={query.refresh}
            onIndexWorktree={() => workspace.onRunCommand(gt`Index`, "fox index .")}
          />
        ) : (
          <FoxNotice>
            <p>{gt`Checking…`}</p>
          </FoxNotice>
        )}
        {pages}
      </div>
    );
  }

  const unchanged = foxVerdictReason(ready) === "no-changes";
  return (
    <div className="flex flex-col gap-4">
      <Verdict ready={ready} answeredAt={query.answeredAt} refreshButton={refreshButton} />
      {unchanged ? null : (
        <>
          {reviewsByImportance ? (
            <Button
              type="button"
              size="sm"
              className="self-start"
              onClick={() => openChangesByImportance(threadRef)}
            >
              {gt`Review changes`}
            </Button>
          ) : null}
          <CallersSection ready={ready} workspace={workspace} />
          <FoxRadarSection
            ready={ready}
            workspace={workspace}
            checkouts={radar.data?.checkouts ?? []}
          />
          <TestsSection
            ready={ready}
            workspace={workspace}
            answeredAt={query.answeredAt}
            isPending={query.isPending}
            refresh={query.refresh}
          />
          <NotesSection ready={ready} workspace={workspace} />
        </>
      )}
      {pages}
      <FoxLimits
        label={gt`Limits of this check (${{ count: ready.coverage.notes.length }})`}
        notes={ready.coverage.notes}
      />
    </div>
  );
}

function useVerdictReason(ready: FoxReadyResult): string | null {
  const gt = useGT();
  switch (foxVerdictReason(ready)) {
    case "callers": {
      const count = ready.callers.untouched ?? 0;
      return count === 0
        ? gt`Callers not updated`
        : gt`${plural({ count }, { one: part`${{ count }} caller not updated`, other: part`${{ count }} callers not updated` })}`;
    }
    case "conflict":
      return gt`Conflicts with another checkout`;
    case "tests-failed":
      return gt`Tests failed`;
    case "tests-not-run":
      return gt`Tests not run on this code`;
    case "no-tests":
      return gt`No related tests`;
    case "unread":
      return gt`Fox could not check everything`;
    default:
      return null;
  }
}

function Verdict({
  ready,
  answeredAt,
  refreshButton,
}: {
  readonly ready: FoxReadyResult;
  readonly answeredAt: number;
  readonly refreshButton: ReactNode;
}) {
  const gt = useGT();
  const reason = foxVerdictReason(ready);
  const why = useVerdictReason(ready);
  const step = reason === "ready" || reason === "no-changes" ? undefined : ready.next[0]?.why;
  const verdict =
    reason === "no-changes"
      ? { label: gt`No changes`, variant: "secondary" as const }
      : ready.state === "ready"
        ? {
            label: gt({ context: "work that can land" })`Ready`,
            variant: "success" as const,
          }
        : ready.state === "blocked"
          ? { label: gt({ context: "work that cannot land" })`Blocked`, variant: "error" as const }
          : { label: gt`Not proven`, variant: "warning" as const };
  return (
    <section aria-label={gt`Verdict`} className="flex flex-col gap-1.5">
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Badge size="lg" variant={verdict.variant}>
            {verdict.label}
          </Badge>
          <span className="font-mono text-xs break-all text-muted-foreground">
            {ready.branch ?? ready.head?.slice(0, 12)}
          </span>
        </div>
        {refreshButton}
      </div>
      {why === null ? null : <p className="text-sm">{why}</p>}
      {step ? <p className="text-sm text-muted-foreground wrap-anywhere">{step}</p> : null}
      <p className="text-xs text-muted-foreground">
        <T>
          Checked{" "}
          <Var>
            <RelativeTime timestamp={new Date(answeredAt).toISOString()} />
          </Var>
        </T>
      </p>
    </section>
  );
}

function CallersSection({
  ready,
  workspace,
}: {
  readonly ready: FoxReadyResult;
  readonly workspace: FoxWorkspace;
}) {
  const gt = useGT();
  const { callers } = ready;
  const omitted = (callers.untouched ?? 0) - callers.rows.length;
  const guessed = callers.guessed ?? 0;
  return (
    <FoxSection title={gt`Callers`} status={callers.status}>
      {callers.status === "passed" ? (
        <p>{gt`No unchanged callers.`}</p>
      ) : callers.status === "not_needed" ? (
        <p>{gt`No code changed.`}</p>
      ) : callers.status === "unknown" ? (
        <p>{gt`Fox could not check the callers.`}</p>
      ) : null}
      {callers.rows.length > 0 ? (
        <>
          <ul className="flex flex-col gap-2">
            {callers.rows.map((row) => (
              <li key={`${row.path}:${row.line}`} className="flex flex-col items-start gap-0.5">
                <FoxLocation threadRef={workspace.threadRef} {...row} />
                <span className="wrap-anywhere">
                  {row.caller === null
                    ? gt`Top-level code calls ${{ target: row.targets.join(", ") }}`
                    : gt`${{ caller: row.caller }} calls ${{ target: row.targets.join(", ") }}`}
                </span>
              </li>
            ))}
          </ul>
          {omitted > 0 ? (
            <p>
              {gt`${plural(
                { count: omitted },
                {
                  one: part`${{ count: omitted }} more caller omitted.`,
                  other: part`${{ count: omitted }} more callers omitted.`,
                },
              )}`}
            </p>
          ) : null}
          <FoxAskAgent workspace={workspace} prompt={() => foxCallersPrompt(ready)} />
        </>
      ) : null}
      {guessed > 0 ? (
        <p>
          {gt`${plural(
            { count: guessed },
            {
              one: part`${{ count: guessed }} more caller is a guess. Run ${{ command: "fox check --base branch" }} to see it.`,
              other: part`${{ count: guessed }} more callers are guesses. Run ${{ command: "fox check --base branch" }} to see them.`,
            },
          )}`}
        </p>
      ) : null}
    </FoxSection>
  );
}

function TestsSection({
  ready,
  workspace,
  answeredAt,
  isPending,
  refresh,
}: {
  readonly ready: FoxReadyResult;
  readonly workspace: FoxWorkspace;
  readonly answeredAt: number;
  readonly isPending: boolean;
  readonly refresh: () => void;
}) {
  const gt = useGT();
  const { visible } = workspace;
  const { tests } = ready;
  const selected = tests.selected ?? 0;
  const {
    canRun,
    state: runState,
    run,
  } = useReadyChecks(workspace, ready, answeredAt, isPending, visible, refresh);
  const isRunning = runState === "running";
  const runnable = selected > 0 && tests.status !== "passed";
  return (
    <FoxSection title={gt`Tests`} status={tests.status}>
      <p>
        {tests.status === "not_needed"
          ? gt`No code changed.`
          : tests.status === "unknown"
            ? gt`Fox could not tell which tests reach this change.`
            : selected === 0
              ? tests.status === "passed"
                ? gt`Full test suite passed.`
                : gt`No related tests.`
              : gt`${plural(
                  { count: selected },
                  {
                    one: part`${{ count: selected }} test reaches this change, ${{ certain: tests.certain ?? 0 }} for certain.`,
                    other: part`${{ count: selected }} tests reach this change, ${{ certain: tests.certain ?? 0 }} for certain.`,
                  },
                )}`}
      </p>
      {selected > 0 && !tests.complete ? <p>{gt`Incomplete test list.`}</p> : null}
      {tests.at !== null ? (
        <p>
          <T>
            Last run on this exact code{" "}
            <Var>
              <RelativeTime timestamp={tests.at} />
            </Var>
          </T>
        </p>
      ) : tests.status === "not_run" && selected > 0 ? (
        <p>{gt`No run on this exact code yet.`}</p>
      ) : null}
      {!runnable ? null : canRun ? (
        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={isPending || runState === "waiting" || isRunning}
          onClick={() => void run().catch(() => undefined)}
        >
          {gt({ context: "verb, runs the tests" })`Run them`}
        </Button>
      ) : (
        <p>{gt`This device may not use the terminal, so it cannot run them.`}</p>
      )}
      {runState === "idle" ? null : (
        <p role="status">
          {isRunning
            ? gt`The tests are running in the terminal.`
            : runState === "waiting"
              ? gt`Test command sent.`
              : gt`No result for this revision.`}
        </p>
      )}
    </FoxSection>
  );
}

function NotesSection({
  ready,
  workspace,
}: {
  readonly ready: FoxReadyResult;
  readonly workspace: FoxWorkspace;
}) {
  const gt = useGT();
  const { notes } = ready;
  const omitted = (notes.stale ?? 0) - notes.rows.length;
  return (
    <FoxSection title={gt({ context: "saved notes about the code" })`Notes`} status={notes.status}>
      <p>
        {notes.status === "unknown"
          ? gt`Fox could not check the notes.`
          : notes.rows.length === 0
            ? gt`No note cites code that this change removed.`
            : gt`Notes citing removed or renamed code.`}
      </p>
      {notes.rows.length > 0 ? (
        <ul className="flex flex-col gap-2">
          {notes.rows.map((row) => (
            <li key={`${row.path}:${row.line}`} className="flex flex-col items-start gap-0.5">
              <FoxLocation threadRef={workspace.threadRef} {...row} />
              <span dir="auto" className="wrap-anywhere">
                {row.text}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {omitted > 0 ? (
        <p>
          {gt`${plural(
            { count: omitted },
            {
              one: part`${{ count: omitted }} more note omitted.`,
              other: part`${{ count: omitted }} more notes omitted.`,
            },
          )}`}
        </p>
      ) : null}
    </FoxSection>
  );
}
