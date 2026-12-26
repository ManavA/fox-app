import {
  foxCallersPrompt,
  foxVerdictReason,
  foxTestEvidence,
  foxTestRunState,
} from "@t3tools/client-runtime/state/fox";
import { AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import type { FoxReadyResult } from "@t3tools/contracts/fox";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { part, plural, T, useGT, Var } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { useFoxPanelStore } from "../../foxPanelStore";
import { filesystemEnvironment } from "../../state/filesystem";
import { useEnvironmentScope } from "../../state/session";
import { useThreadRunningTerminalIds } from "../../state/terminalSessions";
import { RelativeTime } from "../RelativeTime";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { RefreshIcon } from "../ui/refresh-icon";
import { FoxLocation } from "./FoxLocation";
import { FoxNotice, FoxQueryProblem } from "./FoxNotice";
import { FoxRadarSection } from "./FoxRadarSection";
import { FoxAskAgent, FoxSection } from "./FoxSection";
import { foxTarget, type FoxWorkspace } from "./foxWorkspace";
import { useFoxQuery } from "./useFoxQuery";

export function FoxReadyView({ workspace }: { readonly workspace: FoxWorkspace }) {
  const gt = useGT();
  const { threadRef, project, worktreePath } = workspace;
  const query = useFoxQuery(workspace, (fresh) =>
    filesystemEnvironment.foxReady(foxTarget(workspace, fresh)),
  );
  const ready = query.data;
  const overlaps = ready !== null && ready.radar.rows.length > 0;
  const radar = useFoxQuery(workspace, (fresh) =>
    overlaps ? filesystemEnvironment.foxRadar(foxTarget(workspace, fresh)) : null,
  );
  const refresh = () => {
    query.refresh();
    if (overlaps) radar.refresh();
  };
  const refreshButton = (
    <Button
      type="button"
      size="icon-xs"
      variant="ghost"
      aria-label={gt`Refresh`}
      disabled={query.isPending}
      onClick={refresh}
    >
      <RefreshIcon refreshing={query.isPending} />
    </Button>
  );

  if (query.failure !== null || query.error !== null || ready === null) {
    return (
      <div className="flex items-start justify-between gap-2">
        {query.error !== null ? (
          <FoxQueryProblem
            environmentId={threadRef.environmentId}
            projectId={project.id}
            worktreePath={worktreePath}
            failure={query.failure}
            error={query.error}
            onRetry={query.refresh}
          />
        ) : (
          <FoxNotice>
            <p>{gt`Fox is checking this branch. The first check of a checkout also indexes it.`}</p>
          </FoxNotice>
        )}
        {refreshButton}
      </div>
    );
  }

  const unchanged = foxVerdictReason(ready) === "no-changes";
  return (
    <div className="flex flex-col gap-4">
      <Verdict ready={ready} answeredAt={query.answeredAt} refreshButton={refreshButton} />
      {unchanged ? null : (
        <>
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
      <Limits notes={ready.coverage.notes} />
    </div>
  );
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
  const sentence = () => {
    switch (reason) {
      case "no-changes":
        return gt`This branch has no changes yet. Fox answers once an agent edits a file.`;
      case "callers":
        return gt`${plural(
          { count: ready.callers.untouched ?? 0 },
          {
            one: part`${{ count: ready.callers.untouched ?? 0 }} caller still uses the old form of code that changed.`,
            other: part`${{ count: ready.callers.untouched ?? 0 }} callers still use the old form of code that changed.`,
          },
        )}`;
      case "conflict":
        return gt`Work in another checkout conflicts with this branch.`;
      case "tests-failed":
        return gt`Tests failed on this exact code.`;
      case "unread":
        return gt`Fox could not check every part. The limits below say why.`;
      case "no-tests":
        return gt`Fox found no test that reaches this change.`;
      case "tests-not-run":
        return gt`Not every test that reaches this change has passed on this exact code.`;
      case "ready":
        return ready.tests.status === "not_needed"
          ? gt`Fox found no certain problem, and no code changed.`
          : gt`Fox found no certain problem, and the tests passed on this exact code.`;
      case "unknown":
        return ready.next[0]?.why ?? gt`Evidence is missing. The limits below say what.`;
    }
  };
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
      <p className="text-sm">{sentence()}</p>
      {ready.state === "ready" && reason !== "no-changes" ? (
        <p className="text-xs text-muted-foreground">
          <T>Covers callers, other checkouts, tests and notes. It does not cover reviews or CI.</T>
        </p>
      ) : null}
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
        <p>{gt`No certain caller was missed.`}</p>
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
  const { threadRef, visible, onRunCommand } = workspace;
  const { tests } = ready;
  const selected = tests.selected ?? 0;
  const canRun = useEnvironmentScope(threadRef.environmentId, AuthTerminalOperateScope);
  const request = useFoxPanelStore(
    (state) => state.testRequests[scopedThreadKey(threadRef)] ?? null,
  );
  const evidence = foxTestEvidence(ready);
  const runState = foxTestRunState({
    request,
    evidence,
    runningTerminalIds: useThreadRunningTerminalIds(threadRef),
    answeredAt,
    isPending,
  });
  const isRunning = runState === "running";
  const wasRunning = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the fox CLI for the new evidence when the terminal's test process ends
  useEffect(() => {
    if (wasRunning.current && !isRunning && visible) refresh();
    wasRunning.current = isRunning;
  }, [isRunning, visible, refresh]);

  const run = async () => {
    const { setTestRequest } = useFoxPanelStore.getState();
    const sent = { evidence, sentAt: Date.now() };
    setTestRequest(threadRef, { ...sent, terminalId: null });
    const terminalId = await onRunCommand(gt`Fox tests`, "fox tests diff --run");
    setTestRequest(threadRef, terminalId === null ? null : { ...sent, terminalId });
  };

  const runnable = selected > 0 && tests.status !== "passed";
  return (
    <FoxSection title={gt`Tests`} status={tests.status}>
      <p>
        {tests.status === "not_needed"
          ? gt`No code changed, so no test has to run.`
          : tests.status === "unknown"
            ? gt`Fox could not tell which tests reach this change.`
            : selected === 0
              ? tests.status === "passed"
                ? gt`No test reaches this change, but the project's full tests passed on this exact code.`
                : gt`No test reaches this change. Run ${{ command: "fox tests --all --run" }} in a terminal to check it with the full tests.`
              : gt`${plural(
                  { count: selected },
                  {
                    one: part`${{ count: selected }} test reaches this change, ${{ certain: tests.certain ?? 0 }} for certain.`,
                    other: part`${{ count: selected }} tests reach this change, ${{ certain: tests.certain ?? 0 }} for certain.`,
                  },
                )}`}
      </p>
      {selected > 0 && !tests.complete ? <p>{gt`The list can miss some tests.`}</p> : null}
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
          onClick={() => void run()}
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
              ? gt`Sent to the terminal. Fox shows the result here when the run leaves one.`
              : gt`No result for this exact code arrived. Look at the terminal, then run them again.`}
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
            : gt`These notes cite code that this change removed or renamed. Update or delete them.`}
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

function Limits({ notes }: { readonly notes: ReadonlyArray<string> }) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  if (notes.length === 0) return null;
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
        <ChevronRightIcon className={open ? "size-3.5 rotate-90" : "size-3.5 rtl:rotate-180"} />
        {gt`Limits of this check (${{ count: notes.length }})`}
      </CollapsibleTrigger>
      <CollapsiblePanel>
        <ul className="flex list-disc flex-col gap-1 ps-5 pt-2 text-xs text-muted-foreground">
          {[...new Set(notes)].map((note) => (
            <li key={note} dir="auto" className="wrap-anywhere">
              {note}
            </li>
          ))}
        </ul>
      </CollapsiblePanel>
    </Collapsible>
  );
}
