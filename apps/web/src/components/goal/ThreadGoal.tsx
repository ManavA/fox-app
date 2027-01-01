import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { GoalAction } from "@t3tools/contracts/goal";
import { useAtomValue } from "@effect/atom-react";
import { useMessages } from "gt-react";
import { lazy, Suspense, useState } from "react";
import { orchestrationEnvironment } from "../../state/orchestration";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { useThreadGoals } from "./threadGoals";

const GoalLine = lazy(() => import("./GoalLine").then((m) => ({ default: m.GoalLine })));
const GoalPanel = lazy(() => import("./GoalPanel").then((m) => ({ default: m.GoalPanel })));

export function ThreadGoal({
  environmentId,
  threadId,
  onOpenThread,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly onOpenThread: (threadId: ThreadId, environmentId: EnvironmentId) => void;
}) {
  const m = useMessages();
  const { data } = useThreadGoals(environmentId, threadId);
  const act = useAtomCommand(orchestrationEnvironment.goal.act, { reportFailure: false });
  const canAct = useAtomValue(orchestrationEnvironment.goal.act.permissionAtom(environmentId));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const goal = data?.goals[0];
  const halted = goal?.status === "paused" || goal?.status === "stopped";
  const races = useEnvironmentQuery(
    halted
      ? orchestrationEnvironment.swarm.subscribe({
          environmentId,
          input: { threadId, racesOnly: true },
        })
      : null,
  );
  const racer = races.data?.swarms
    .filter((group) => group.race !== undefined && group.leadThreadId === threadId)
    .flatMap((group) => group.workers)
    .find((worker) => worker.threadId !== null && worker.endedAt === null)?.threadId;
  if (goal === undefined) return null;
  const run = async (action: GoalAction["action"]) => {
    setBusy(true);
    setError(null);
    const result = await act({ environmentId, input: { goalId: goal.goalId, action } });
    setBusy(false);
    if (result._tag === "Success") return true;
    setError(formatEnvironmentQueryError(result.cause, m));
    return false;
  };
  return (
    <Suspense>
      <GoalLine
        key={goal.goalId}
        environmentId={environmentId}
        goal={goal}
        turns={data?.turns ?? []}
        canAct={canAct}
        busy={busy}
        racer={racer ?? null}
        error={draft === null ? error : null}
        onAction={(type) => void run({ type })}
        onEdit={() => {
          setError(null);
          setDraft(goal.text);
        }}
        onOpenThread={(id) => onOpenThread(id, environmentId)}
      />
      {draft === null ? null : (
        <GoalPanel
          text={draft}
          onTextChange={setDraft}
          proposal={{ checks: null, error: null, retry: () => undefined }}
          initial={goal}
          busy={busy}
          error={error}
          onClose={() => setDraft(null)}
          onSubmit={(settings) => {
            void run({ type: "edit", text: draft.trim(), ...settings }).then((saved) => {
              if (saved) setDraft(null);
            });
          }}
        />
      )}
    </Suspense>
  );
}
