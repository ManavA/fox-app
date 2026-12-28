import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts/orchestrationV2";
import { clashesForThread, swarmWorkingChild } from "@t3tools/client-runtime/state/orchestration";
import type { ComponentProps } from "react";
import { useMessages } from "gt-react";
import { agentActivityText } from "../AgentActivityLine";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";
import { CollisionRow } from "../fox/CollisionRows";
import { V2LifecycleRow } from "./V2LifecycleRow";

export function ClashRowsForWorkers({
  environmentId,
  threadId,
  rows,
  runs,
  onOpenThread,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly rows: ReadonlyArray<OrchestrationV2ProjectedTurnItem>;
  readonly runs: ComponentProps<typeof V2LifecycleRow>["runs"];
  readonly onOpenThread: ComponentProps<typeof V2LifecycleRow>["onOpenThread"];
}) {
  const m = useMessages();
  const { data } = useEnvironmentQuery(
    orchestrationEnvironment.swarm.subscribe({ environmentId, input: { threadId } }),
  );
  const clashes = clashesForThread(data, threadId, true);
  const lastRowForClash = new Map(
    clashes.map((clash) => [
      clash.id,
      rows.findLast(
        ({ item }) =>
          item.type === "subagent" &&
          item.remoteChild === undefined &&
          item.childThreadId !== null &&
          (clash.left.threadIds.includes(item.childThreadId) ||
            clash.right.threadIds.includes(item.childThreadId)),
      )?.item.id,
    ]),
  );
  return rows.map(({ item }) => {
    if (item.type !== "subagent") return null;
    const childId = item.remoteChild?.threadId ?? item.childThreadId;
    const worker = swarmWorkingChild(
      data,
      item.remoteChild?.environmentId ?? environmentId,
      childId,
    );
    const liveProgress = worker?.lastActivity
      ? agentActivityText(worker.lastActivity, m)
      : worker?.lastLine;
    return (
      <div key={item.id}>
        <V2LifecycleRow
          environmentId={environmentId}
          item={item}
          runs={runs}
          liveProgress={liveProgress ?? undefined}
          onOpenThread={onOpenThread}
        />
        {childId === null
          ? null
          : clashes
              .filter((clash) => lastRowForClash.get(clash.id) === item.id)
              .map((clash) => (
                <div key={clash.id} className="ps-7">
                  <CollisionRow environmentId={environmentId} threadId={childId} clash={clash} />
                </div>
              ))}
      </div>
    );
  });
}
