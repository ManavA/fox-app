import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2PendingBackgroundTask } from "@t3tools/contracts/orchestrationV2";
import { workersAskingThere } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import { T } from "gt-react";

import { useSideThreadTrigger } from "../../hooks/useSideThreadTrigger";
import { useLinkedThreadOpener } from "../../state/linkedThreadView";
import { InlineButton } from "../ui/button";

/** Opens the worker on another computer that has waited longest for an approval. */
export function OpenWaitingWorker(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly tasks: ReadonlyArray<OrchestrationV2PendingBackgroundTask>;
}) {
  const [worker] = workersAskingThere(props.tasks);
  const opener = useLinkedThreadOpener(
    scopeThreadRef(props.environmentId, props.threadId),
    worker,
    worker?.title ?? null,
  );
  const trigger = useSideThreadTrigger();
  if (opener === null) return null;
  return (
    <InlineButton {...trigger(opener.open, { panel: opener.mode === "linked" })}>
      <T>Open approval</T>
    </InlineButton>
  );
}
