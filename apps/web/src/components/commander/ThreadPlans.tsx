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
  askersOnly = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId?: ThreadId;
  /** Only the apps that ask for permission, which need the person. */
  readonly askersOnly?: boolean;
}) {
  const data = useThreadPlans(environmentId, threadId);
  const plans = data === null || askersOnly ? [] : data.plans;
  const asked = threadId === undefined && data?.askers !== undefined;
  if (data === null || (plans.length === 0 && !asked)) return null;
  return (
    <Suspense>
      <PlanCards environmentId={environmentId} list={{ ...data, plans }} />
    </Suspense>
  );
}

export function useThreadPlans(environmentId: EnvironmentId, threadId?: ThreadId) {
  const supported = useServerConfigs().get(environmentId)?.environment.capabilities.plans === true;
  return useEnvironmentQuery(
    supported
      ? orchestrationEnvironment.plan.subscribe({
          environmentId,
          input: threadId === undefined ? {} : { threadId },
        })
      : null,
  ).data;
}
