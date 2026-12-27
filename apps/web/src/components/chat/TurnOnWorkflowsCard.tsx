import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { T, useGT } from "gt-react";
import { CheckIcon, WorkflowIcon } from "lucide-react";

import { newMessageId } from "../../lib/utils";
import { useThreadShell } from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { DEFAULT_INTERACTION_MODE } from "../../types";
import { Button } from "../ui/button";
import { useTurnOnWorkflows } from "../workflows/useTurnOnWorkflows";
import { WorkLogRow } from "./WorkLog";

/** An agent was asked to watch a page while Workflows are off: one press turns them on and sends it on. */
export function TurnOnWorkflowsCard({
  environmentId,
  threadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const gt = useGT();
  const { on, lockedBy, turningOn, turnOn } = useTurnOnWorkflows(environmentId);
  const thread = useThreadShell(scopeThreadRef(environmentId, threadId));
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn);

  if (on) {
    return (
      <WorkLogRow
        data-v2-item-type="system_notice"
        icon={<WorkflowIcon className="size-3.5 text-muted-foreground" />}
        label={
          <span className="flex min-w-0 items-center gap-1.5 text-sm text-muted-foreground">
            <span className="truncate">
              <T>Workflows are on</T>
            </span>
            <CheckIcon aria-hidden className="size-3.5 shrink-0 text-success-foreground" />
          </span>
        }
      />
    );
  }

  const goOn = () => {
    if (thread === null) return;
    void startTurn({
      environmentId,
      input: {
        threadId,
        message: {
          messageId: newMessageId(),
          role: "user",
          text: gt`Workflows are on now. Go on with the watch.`,
          attachments: [],
        },
        runtimeMode: thread.runtimeMode,
        interactionMode: DEFAULT_INTERACTION_MODE,
        // The agent may still be ending the turn that asked.
        dispatchMode: "queue",
      },
    });
  };
  return (
    <div
      data-v2-item-type="system_notice"
      className="flex min-w-0 flex-col gap-3 rounded-xl border border-border/60 bg-card p-4"
    >
      <div className="flex min-w-0 items-center gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border/60 bg-background">
          <WorkflowIcon aria-hidden className="size-5" />
        </span>
        <p className="min-w-0 flex-1 text-sm font-medium text-foreground">
          <T>Turn on Workflows to watch this page</T>
        </p>
        {lockedBy === undefined ? (
          <Button
            type="button"
            size="xs"
            className="shrink-0"
            disabled={turningOn || thread === null}
            onClick={() => turnOn(goOn)}
          >
            <T>Turn on</T>
          </Button>
        ) : null}
      </div>
      <p className="text-sm text-muted-foreground">
        {lockedBy === undefined ? (
          <T>
            Fox checks the page by itself and starts no model while nothing changes. The agent goes
            on once it is on. You can turn it off in Settings → Labs.
          </T>
        ) : (
          gt`${{ organization: lockedBy }} keeps Workflows off on this computer.`
        )}
      </p>
    </div>
  );
}
