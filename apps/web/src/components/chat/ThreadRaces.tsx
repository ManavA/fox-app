import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { useEnvironmentScope } from "../../state/session";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { RaceAction, SwarmWorker } from "@t3tools/contracts/swarm";
import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react";
import { useState } from "react";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";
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
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const { data } = useEnvironmentQuery(
    orchestrationEnvironment.swarm.subscribe({
      environmentId,
      input: { threadId, racesOnly: true },
    }),
  );
  const act = useAtomCommand(orchestrationEnvironment.swarm.raceAction);
  const canKeep = useAtomValue(
    orchestrationEnvironment.swarm.raceAction.permissionAtom(environmentId),
  );
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const groups = data?.swarms.filter(
    (group) => group.race !== undefined && group.leadThreadId === threadId,
  );
  if (!groups?.length) return null;

  const onAction = async (swarmId: string, action: RaceAction["action"]) => {
    setBusy(true);
    try {
      const input = { leadThreadId: threadId, swarmId, action };
      const result = await act({ environmentId, input });
      if (
        action.type === "keep" &&
        result._tag === "Success" &&
        result.value === "confirm-discard" &&
        window.confirm(gt`Discard the other agents' changes and remove their worktrees?`)
      ) {
        await act({ environmentId, input: { ...input, action: { ...action, discard: true } } });
      }
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="chat-content-lane space-y-2">
      {groups.map((group) => (
        <RaceCard
          key={group.swarmId}
          group={group}
          busy={busy}
          canKeep={canKeep && canOperate}
          onSeeChanges={onSeeChanges}
          onAction={(action) => void onAction(group.swarmId, action)}
        />
      ))}
    </div>
  );
}
