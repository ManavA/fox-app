import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { Plan, PlanAction, PlanAsker, PlanList } from "@t3tools/contracts/commander";
import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { useComposerDraftStore } from "../../composerDraftStore";
import { orchestrationEnvironment } from "../../state/orchestration";
import { formatEnvironmentQueryError } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { useTurnOnWorkflows } from "../workflows/useTurnOnWorkflows";
import { Button } from "../ui/button";
import { PlanCard } from "./PlanCard";

export function PlanCards({
  environmentId,
  list,
}: {
  readonly environmentId: EnvironmentId;
  readonly list: PlanList;
}) {
  const newest = list.plans[0]?.planId;
  return (
    // One limit for all of them, so that many open plans leave room for what is above or below.
    <div className="max-h-[min(56dvh,36rem)] overflow-y-auto">
      {list.askers?.map((asker) => (
        <Asker key={asker.sessionId} environmentId={environmentId} asker={asker} />
      ))}
      {list.plans.map((plan) => (
        <LivePlanCard
          key={plan.planId}
          environmentId={environmentId}
          plan={plan}
          list={list}
          startsOpen={plan.planId === newest}
        />
      ))}
    </div>
  );
}

function Asker({
  environmentId,
  asker: { sessionId, label, address },
}: {
  readonly environmentId: EnvironmentId;
  readonly asker: PlanAsker;
}) {
  const gt = useGT();
  const m = useMessages();
  const access = useAtomCommand(orchestrationEnvironment.plan.access, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const answer = async (action: "allow" | "refuse") => {
    setBusy(true);
    setError(null);
    const result = await access({ environmentId, input: { action, sessionId } });
    setBusy(false);
    if (result._tag === "Failure") setError(formatEnvironmentQueryError(result.cause, m));
  };
  const app = address === null ? label : `${label} (${address})`;
  return (
    <section
      aria-label={gt`An app asks for permission`}
      className="mx-auto w-full max-w-(--chat-content-max-width) space-y-2 px-2 pb-4 text-xs text-foreground"
    >
      <p className="wrap-anywhere">
        {gt`${{ app }} asks to try plans and turn them on. Allow it only if you asked for it there yourself.`}
      </p>
      {error === null ? null : (
        <p role="alert" className="text-destructive-foreground">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void answer("allow")}>
          <T context="verb, gives an app permission">Allow</T>
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void answer("refuse")}>
          <T context="verb, refuses an app permission">Refuse</T>
        </Button>
      </div>
    </section>
  );
}

function LivePlanCard({
  environmentId,
  plan,
  list,
  startsOpen,
}: {
  readonly environmentId: EnvironmentId;
  readonly plan: Plan;
  readonly list: PlanList;
  readonly startsOpen: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const act = useAtomCommand(orchestrationEnvironment.plan.act, { reportFailure: false });
  const access = useAtomCommand(orchestrationEnvironment.plan.access, { reportFailure: false });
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
  const ask = async () => {
    setBusy(true);
    setError(null);
    const result = await access({ environmentId, input: { action: "ask" } });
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
      startsOpen={startsOpen}
      ask={list.ask}
      onAsk={() => void ask()}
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
