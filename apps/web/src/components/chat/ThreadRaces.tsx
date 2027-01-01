import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { useEnvironmentScope } from "../../state/session";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { RaceAction, RaceActionResult, Swarm, SwarmWorker } from "@t3tools/contracts/swarm";
import { useAtomValue } from "@effect/atom-react";
import { useGT, useMessages } from "gt-react";
import { useId, useState, type ReactNode } from "react";
import { ChevronDownIcon } from "lucide-react";
import { swarmProgress } from "@t3tools/client-runtime/state/swarm-progress";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { textDirection } from "~/textDirection";
import { cn } from "~/lib/utils";
import { orchestrationEnvironment } from "../../state/orchestration";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "../../state/query";
import { requestConfirmDialog } from "../../confirmDialog";
import { programsRunningText, resolveMarkedText } from "@t3tools/client-runtime/errors";
import { programsAnswerFor } from "@t3tools/client-runtime/state/vcs";
import { askToStopPrograms } from "../../lib/programsQuestion";
import { useOwnerWindow } from "../../lib/ownerWindow";
import { useAtomCommand } from "../../state/use-atom-command";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { AddToProject } from "../home/AddToProject";
import { RaceCard, WorkingAgentTime } from "./RaceCard";

export function useThreadSwarms(thread: ScopedThreadRef | null) {
  return useEnvironmentQuery(
    thread === null
      ? null
      : orchestrationEnvironment.swarm.subscribe({
          environmentId: thread.environmentId,
          input: { threadId: thread.threadId },
        }),
  ).data?.swarms;
}

export function ThreadRaces({
  environmentId,
  threadId,
  swarms,
  progressOnly = false,
  onSeeChanges,
  onOpen,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly swarms: ReadonlyArray<Swarm> | undefined;
  readonly progressOnly?: boolean;
  readonly onSeeChanges: (worker: SwarmWorker) => void;
  readonly onOpen: (worker: SwarmWorker) => void;
}) {
  const m = useMessages();
  const act = useAtomCommand(orchestrationEnvironment.swarm.raceAction, { reportFailure: false });
  const stop = useAtomCommand(orchestrationEnvironment.swarm.stop, { reportFailure: false });
  const canKeep = useAtomValue(
    orchestrationEnvironment.swarm.raceAction.permissionAtom(environmentId),
  );
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const groups = swarms?.flatMap<{ group: Swarm; progress: WorkerGroupProgress | null }>(
    (group) => {
      if (group.leadThreadId !== threadId) return [];
      const progress = swarmProgress(group.workers);
      if (progress !== null) return progressOnly ? [{ group, progress }] : [];
      return !progressOnly && group.race !== undefined ? [{ group, progress }] : [];
    },
  );
  if (!groups?.length) return null;

  return (
    <div className={progressOnly ? "min-w-0" : "chat-content-lane space-y-2"}>
      {groups.map(({ group, progress }) => {
        const race = group.race ? (
          <RaceResultCard
            group={group}
            canKeep={canKeep && canOperate}
            onSeeChanges={onSeeChanges}
            onOpen={onOpen}
            onStop={async () => {
              const result = await stop({ environmentId, input: { swarmId: group.swarmId } });
              return result._tag === "Failure"
                ? formatEnvironmentQueryError(result.cause, m)
                : undefined;
            }}
            runAction={async (action) => {
              const result = await act({
                environmentId,
                input: { leadThreadId: threadId, swarmId: group.swarmId, action },
              });
              return result._tag === "Failure"
                ? { error: formatEnvironmentQueryError(result.cause, m) }
                : { value: result.value };
            }}
          />
        ) : null;
        if (progress === null) return race ? <div key={group.swarmId}>{race}</div> : null;
        return (
          <WorkerProgress key={group.swarmId} group={group} progress={progress}>
            {race ?? <SwarmProgressWorkers workers={group.workers} onOpen={onOpen} />}
          </WorkerProgress>
        );
      })}
    </div>
  );
}

type WorkerGroupProgress = NonNullable<ReturnType<typeof swarmProgress<SwarmWorker>>>;

function WorkerProgress({
  group,
  progress,
  children,
}: {
  readonly group: Swarm;
  readonly progress: WorkerGroupProgress;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const id = useId();
  const [open, setOpen] = useState(false);
  const title = progress.current.map((worker) => worker.title).join(", ") || group.title;
  const { next } = progress;
  return (
    <div className="min-w-0" data-worker-progress>
      <button
        type="button"
        aria-controls={id}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex min-h-7 w-full min-w-0 items-center gap-2 rounded px-2 text-start text-xs text-muted-foreground hover:bg-muted/50 focus-visible:outline-ring"
      >
        <ChevronDownIcon aria-hidden className={cn("size-3 shrink-0", !open && "-rotate-90")} />
        <span
          className="min-w-0 max-w-[50%] truncate text-foreground/90"
          dir={textDirection(title)}
        >
          {title}
        </span>
        <span className="shrink-0 tabular-nums">
          {gt`${{ position: progress.finished }} of ${{ count: progress.total }}`}
        </span>
        <span className="shrink-0">{gt`Finished`}</span>
        {next === null ? null : (
          <span className="flex min-w-0 shrink items-center gap-1">
            <span aria-hidden>·</span>
            <span className="shrink-0">{gt`Next`}</span>
            <span className="truncate" dir={textDirection(next.title)}>
              {next.title}
            </span>
          </span>
        )}
      </button>
      <div id={id} className="max-h-[40dvh] overflow-auto" hidden={!open}>
        {open ? children : null}
      </div>
    </div>
  );
}

function SwarmProgressWorkers({
  workers,
  onOpen,
}: {
  readonly workers: ReadonlyArray<SwarmWorker>;
  readonly onOpen: (worker: SwarmWorker) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const status = {
    queued: gt`Waiting`,
    working: gt`Working`,
    blocked: gt`Needs a reply`,
    done: gt`Finished`,
    failed: gt`Failed`,
    stopped: gt`Stopped`,
  };
  return (
    <ul className="divide-y divide-border/50 px-2 text-xs">
      {workers.map((worker) => {
        const duration =
          worker.startedAt === null || worker.endedAt === null
            ? null
            : Date.parse(worker.endedAt) - Date.parse(worker.startedAt);
        return (
          <li key={worker.workerId} className="flex min-w-0 items-baseline gap-2 py-1.5">
            {worker.threadId === null ? (
              <span className="min-w-0 flex-1 wrap-anywhere">{worker.title}</span>
            ) : (
              <button
                type="button"
                className="min-w-0 flex-1 text-start wrap-anywhere hover:underline"
                onClick={() => onOpen(worker)}
              >
                {worker.title}
              </button>
            )}
            <span className="shrink-0 text-muted-foreground">{status[worker.state]}</span>
            {duration !== null && Number.isFinite(duration) && duration >= 0 ? (
              <span className="shrink-0 text-muted-foreground tabular-nums">
                {formatDuration(duration, m)}
              </span>
            ) : worker.startedAt !== null &&
              (worker.state === "working" || worker.state === "blocked") ? (
              <WorkingAgentTime startedAt={worker.startedAt} />
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

export function RaceResultCard({
  group,
  canKeep,
  runAction,
  onStop,
  onSeeChanges,
  onOpen,
}: {
  readonly group: Swarm;
  readonly canKeep: boolean;
  readonly runAction: (
    action: RaceAction["action"],
  ) => Promise<{ error: string } | { value: RaceActionResult }>;
  /** Resolves with what went wrong. */
  readonly onStop: () => Promise<string | undefined>;
  readonly onSeeChanges: (worker: SwarmWorker) => void;
  readonly onOpen: (worker: SwarmWorker) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const view = useOwnerWindow();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [refused, setRefused] = useState<string>();

  /** Asks before programs of agents are stopped, and then tries again. */
  const run = async (
    action: RaceAction["action"],
  ): Promise<{ error: string } | { value: RaceActionResult }> => {
    const result = await runAction(action);
    if ("error" in result || typeof result.value !== "object" || !("programs" in result.value)) {
      return result;
    }
    const { programs } = result.value;
    const kind = action.type === "undo" ? "undo" : "continue";
    return (await askToStopPrograms(programs, kind, view))
      ? run({ ...action, programsAnswer: programsAnswerFor(programs) })
      : result;
  };

  const onAction = async (action: RaceAction["action"]) => {
    setBusy(true);
    setError(undefined);
    setRefused(undefined);
    const work = async () => {
      let result = await run(action);
      if (
        action.type === "keep" &&
        "value" in result &&
        typeof result.value === "object" &&
        "discardWorkerIds" in result.value
      ) {
        const { discardWorkerIds } = result.value;
        const agents = group.workers.filter((worker) => discardWorkerIds.includes(worker.workerId));
        if (agents.length !== discardWorkerIds.length || agents.length === 0) {
          setError(gt`The race changed. Try again.`);
          return;
        }
        const names = agents.map((worker) => worker.title).join(", ");
        const winner = group.workers.find((worker) => worker.workerId === action.workerId);
        const files = group.race?.results[action.workerId]?.files ?? 0;
        const confirmed = await requestConfirmDialog(
          `${
            files === 1
              ? gt`1 file from ${{ name: winner?.title ?? "" }} goes into the project folder.`
              : gt`${{ count: files }} files from ${{ name: winner?.title ?? "" }} go into the project folder.`
          }\n${gt`The changes and folder copies of ${{ names }} are deleted.`}`,
          { variant: "destructive", initialFocus: "cancel", confirmLabel: gt`Keep and delete` },
          view,
        );
        if (confirmed !== true) return;
        result = await run({ ...action, discard: true, discardWorkerIds });
      }
      if ("error" in result) {
        setError(result.error);
        if (action.type === "keep") setRefused(action.workerId);
      } else if (typeof result.value === "object" && "programs" in result.value) {
        setError(resolveMarkedText(programsRunningText(result.value.programs), m));
      } else if (result.value !== "done") setError(gt`The race changed. Try again.`);
    };
    await work().finally(() => setBusy(false));
  };
  const refusedWorker = group.workers.find(({ workerId }) => workerId === refused);
  return (
    <RaceCard
      group={group}
      busy={busy}
      error={error}
      fit={
        refusedWorker?.threadId ? (
          <AddToProject
            threadRef={scopeThreadRef(refusedWorker.environmentId, refusedWorker.threadId)}
            revision={refusedWorker.endedAt}
            fitOnly
          />
        ) : null
      }
      onStop={() => {
        setBusy(true);
        setError(undefined);
        void onStop()
          .then(setError)
          .finally(() => setBusy(false));
      }}
      canKeep={canKeep}
      onSeeChanges={onSeeChanges}
      onOpen={onOpen}
      onAction={(action) => void onAction(action)}
    />
  );
}
