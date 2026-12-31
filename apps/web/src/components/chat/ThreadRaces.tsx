import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { useEnvironmentScope } from "../../state/session";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { RaceAction, RaceActionResult, Swarm, SwarmWorker } from "@t3tools/contracts/swarm";
import { useAtomValue } from "@effect/atom-react";
import { useGT, useMessages } from "gt-react";
import { useState } from "react";
import { orchestrationEnvironment } from "../../state/orchestration";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "../../state/query";
import { requestConfirmDialog } from "../../confirmDialog";
import { programsRunningText, resolveMarkedText } from "@t3tools/client-runtime/errors";
import { programsAnswerFor } from "@t3tools/client-runtime/state/vcs";
import { askToStopPrograms } from "../../lib/programsQuestion";
import { useOwnerWindow } from "../../lib/ownerWindow";
import { useAtomCommand } from "../../state/use-atom-command";
import { RaceCard } from "./RaceCard";

export function ThreadRaces({
  environmentId,
  threadId,
  onSeeChanges,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly onSeeChanges: (worker: SwarmWorker) => void;
}) {
  const m = useMessages();
  const { data } = useEnvironmentQuery(
    orchestrationEnvironment.swarm.subscribe({
      environmentId,
      input: { threadId, racesOnly: true },
    }),
  );
  const act = useAtomCommand(orchestrationEnvironment.swarm.raceAction, { reportFailure: false });
  const canKeep = useAtomValue(
    orchestrationEnvironment.swarm.raceAction.permissionAtom(environmentId),
  );
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const groups = data?.swarms.filter(
    (group) => group.race !== undefined && group.leadThreadId === threadId,
  );
  if (!groups?.length) return null;

  return (
    <div className="chat-content-lane space-y-2">
      {groups.map((group) => (
        <RaceResultCard
          key={group.swarmId}
          group={group}
          canKeep={canKeep && canOperate}
          onSeeChanges={onSeeChanges}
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
      ))}
    </div>
  );
}

export function RaceResultCard({
  group,
  canKeep,
  runAction,
  onSeeChanges,
}: {
  readonly group: Swarm;
  readonly canKeep: boolean;
  readonly runAction: (
    action: RaceAction["action"],
  ) => Promise<{ error: string } | { value: RaceActionResult }>;
  readonly onSeeChanges: (worker: SwarmWorker) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const view = useOwnerWindow();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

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
        const confirmed = await requestConfirmDialog(
          gt`Delete the changes and folder copies for ${{ names }}?`,
          { variant: "destructive", initialFocus: "cancel", confirmLabel: gt`Delete changes` },
          view,
        );
        if (confirmed !== true) return;
        result = await run({ ...action, discard: true, discardWorkerIds });
      }
      if ("error" in result) setError(result.error);
      else if (typeof result.value === "object" && "programs" in result.value) {
        setError(resolveMarkedText(programsRunningText(result.value.programs), m));
      } else if (result.value !== "done") setError(gt`The race changed. Try again.`);
    };
    await work().finally(() => setBusy(false));
  };
  return (
    <RaceCard
      group={group}
      busy={busy}
      error={error}
      canKeep={canKeep}
      onSeeChanges={onSeeChanges}
      onAction={(action) => void onAction(action)}
    />
  );
}
