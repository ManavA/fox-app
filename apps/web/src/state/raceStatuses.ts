import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { RaceStatus } from "@t3tools/contracts/swarm";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { orchestrationEnvironment } from "./orchestration";
import { environmentSummaries } from "./presentation";

export const sidebarRaceStatusesAtom = Atom.make((get) => {
  const statuses = new Map<string, RaceStatus>();
  for (const environmentId of get(environmentSummaries.connectedEnvironmentIdsAtom)) {
    const result = get(
      orchestrationEnvironment.swarmGroups({
        environmentId,
        input: { raceStatusesOnly: true },
      }),
    );
    for (const { threadId, status } of AsyncResult.getOrElse(result, () => null)?.raceStatuses ??
      []) {
      statuses.set(scopedThreadKey(scopeThreadRef(environmentId, threadId)), status);
    }
  }
  return statuses;
});
