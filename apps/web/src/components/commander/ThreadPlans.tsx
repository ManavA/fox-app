import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { lazy, Suspense } from "react";

import { useServerConfigs } from "../../state/entities";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";

const PlanCards = lazy(() => import("./PlanCards").then((m) => ({ default: m.PlanCards })));

/** The plans of one chat, or all of this computer. */
export function ThreadPlans({
  environmentId,
  threadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId?: ThreadId;
}) {
  const supported = useServerConfigs().get(environmentId)?.environment.capabilities.plans === true;
  const { data } = useEnvironmentQuery(
    supported
      ? orchestrationEnvironment.plan.subscribe({
          environmentId,
          input: threadId === undefined ? {} : { threadId },
        })
      : null,
  );
  if (data === null || data.plans.length === 0) return null;
  return (
    <Suspense>
      <PlanCards environmentId={environmentId} list={data} />
    </Suspense>
  );
}
