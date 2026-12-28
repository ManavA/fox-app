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
  const view = useOwnerWindow();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const onAction = async (action: RaceAction["action"]) => {
    setBusy(true);
    setError(undefined);
    const work = async () => {
      let result = await runAction(action);
      if (action.type === "keep" && "value" in result && typeof result.value === "object") {
        const { discardWorkerIds } = result.value;
        const agents = group.workers.filter((worker) => discardWorkerIds.includes(worker.workerId));
        if (agents.length !== discardWorkerIds.length || agents.length === 0) {
          setError(gt`The race changed. Try again.`);
          return;
        }
        const names = agents.map((worker) => worker.title).join(", ");
        const confirmed = await requestConfirmDialog(
          gt`Delete the changes and worktrees for ${{ names }}?`,
          { variant: "destructive", initialFocus: "cancel", confirmLabel: gt`Delete changes` },
          view,
        );
        if (confirmed !== true) return;
        result = await runAction({ ...action, discard: true, discardWorkerIds });
      }
      if ("error" in result) setError(result.error);
      else if (result.value !== "done") setError(gt`The race changed. Try again.`);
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
