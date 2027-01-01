import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { Plan, PlanAction, PlanList } from "@t3tools/contracts/commander";
import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import { useState } from "react";

import { useComposerDraftStore } from "../../composerDraftStore";
import { orchestrationEnvironment } from "../../state/orchestration";
import { formatEnvironmentQueryError } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { useTurnOnWorkflows } from "../workflows/useTurnOnWorkflows";
import { PlanCard } from "./PlanCard";

export function PlanCards({
  environmentId,
  list,
}: {
  readonly environmentId: EnvironmentId;
  readonly list: PlanList;
}) {
  return list.plans.map((plan) => (
    <LivePlanCard key={plan.planId} environmentId={environmentId} plan={plan} list={list} />
  ));
}

function LivePlanCard({
  environmentId,
  plan,
  list,
}: {
  readonly environmentId: EnvironmentId;
  readonly plan: Plan;
  readonly list: PlanList;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const act = useAtomCommand(orchestrationEnvironment.plan.act, { reportFailure: false });
  const canAct = useAtomValue(orchestrationEnvironment.plan.act.permissionAtom(environmentId));
  const { turningOn, turnOn, lockedBy } = useTurnOnWorkflows(environmentId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const openThread = (threadId: ThreadId) =>
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(environmentId, threadId)),
    });
  const run = async (action: PlanAction["action"]) => {
    setBusy(true);
    setError(null);
    const result = await act({
      environmentId,
      input: { planId: plan.planId, version: plan.version, action },
    });
    setBusy(false);
    if (result._tag === "Failure") setError(formatEnvironmentQueryError(result.cause, m));
  };
  const { threadId } = plan;
  return (
    <PlanCard
      environmentId={environmentId}
      plan={plan}
      workflows={list.workflows}
      mayApprove={list.mayApprove}
      canAct={canAct}
      busy={busy || turningOn}
      error={error}
      onAction={(action) => void run(action)}
      onTurnOnWorkflows={lockedBy === undefined ? () => turnOn() : undefined}
      onChange={
        threadId === null
          ? undefined
          : () => {
              const thread = scopeThreadRef(environmentId, threadId);
              const drafts = useComposerDraftStore.getState();
              const written = drafts.getComposerDraft(thread)?.prompt ?? "";
              const ask = gt`Change the plan "${{ title: plan.body.title }}" (${{ id: plan.planId }}): `;
              drafts.setPrompt(thread, written.trim() === "" ? ask : `${written}\n\n${ask}`);
              openThread(threadId);
            }
      }
      onOpenThread={openThread}
    />
  );
}
