import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { toServerClock } from "@t3tools/client-runtime/clock";
import {
  parseScopedThreadKey,
  scopedThreadKey,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import { awayGoals } from "@t3tools/client-runtime/state/goals";
import type { Goal } from "@t3tools/contracts/goal";
import { useAtomValue } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { environmentPresentations } from "../../state/presentation";
import { useServerConfigs } from "../../state/entities";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";

export const useGoalsSupported = (environmentId: EnvironmentId | null) => {
  const configs = useServerConfigs();
  return (
    environmentId !== null && configs.get(environmentId)?.environment.capabilities.goals === true
  );
};

/** One chat's goal, and whether its files changed after its last turn. */
export function useThreadGoals(environmentId: EnvironmentId | null, threadId: ThreadId | null) {
  const supported = useGoalsSupported(environmentId);
  return useEnvironmentQuery(
    supported && environmentId !== null && threadId !== null
      ? orchestrationEnvironment.goal.subscribe({ environmentId, input: { threadId } })
      : null,
  );
}

/** Every goal that a chat still shows, by chat. Empty for a server that keeps none. */
export const allGoalsAtom = Atom.make((get): ReadonlyMap<string, Goal> => {
  const goals = new Map<string, Goal>();
  for (const [environmentId, config] of get(environmentPresentations.serverConfigsAtom)) {
    if (config.environment.capabilities.goals !== true) continue;
    const list = AsyncResult.getOrElse(
      get(orchestrationEnvironment.goal.subscribe({ environmentId, input: {} })),
      () => null,
    );
    for (const goal of list?.goals ?? [])
      goals.set(scopedThreadKey(scopeThreadRef(environmentId, goal.threadId)), goal);
  }
  return goals;
});

export function useAwayGoals(window: { readonly since: number; readonly until: number }) {
  return awayGoals(useAtomValue(allGoalsAtom), window, (key) => {
    const ref = parseScopedThreadKey(key);
    return ref === null ? 0 : toServerClock(ref.environmentId, 0);
  });
}
