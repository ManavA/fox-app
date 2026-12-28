import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  swarmLimitContinuationState,
  threadLimitWaitAt,
} from "@t3tools/client-runtime/state/thread-execution";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { LIMIT_CONTINUATION_PROMPT } from "@t3tools/shared/usageLimits";
import { useNowAfter } from "../../hooks/useDeadline";
import { useEnvironmentScope } from "../../state/session";
import { swarmLimitGroupsAtom, threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { newMessageId } from "~/lib/utils";
import { ComposerBannerStack } from "./ComposerBannerStack";
import { useUsageLimitRecoveryBannerItem } from "./UsageLimitRecoveryBanner";

export function SwarmLimitRecovery({
  threadRef,
  providers,
  timestampFormat,
}: {
  threadRef: ScopedThreadRef | null;
  providers: ReadonlyArray<ServerProvider>;
  timestampFormat: TimestampFormat;
}) {
  const groups = useAtomValue(swarmLimitGroupsAtom(threadRef));
  if (threadRef === null) return null;
  return groups.map(({ id, workers }) => (
    <GroupNotice
      key={id}
      threadRef={threadRef}
      workers={workers}
      providers={providers}
      timestampFormat={timestampFormat}
    />
  ));
}

function GroupNotice({
  threadRef,
  workers,
  providers,
  timestampFormat,
}: {
  threadRef: ScopedThreadRef;
  workers: ReadonlyArray<EnvironmentThreadShell>;
  providers: ReadonlyArray<ServerProvider>;
  timestampFormat: TimestampFormat;
}) {
  const gt = useGT();
  const canOperate = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
  const updateMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata);
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn);
  const now = useNowAfter(null);
  const state = swarmLimitContinuationState(workers, providers, now, gt`Agent group`);
  const runId = workers[0]?.latestRun?.runId;
  const item = useUsageLimitRecoveryBannerItem(
    state && runId
      ? {
          ...state,
          runId,
          canOperate,
          timestampFormat,
          onChange: async ({ autoResume }) => {
            await Promise.all(
              workers.map(async (worker) => {
                const workerRunId = worker.latestRun?.runId;
                const resetAt = threadLimitWaitAt(worker, now);
                if (!workerRunId || resetAt === null) return;
                const result = await updateMetadata({
                  environmentId: worker.environmentId,
                  input: {
                    threadId: worker.id,
                    limitRecovery: {
                      runId: workerRunId,
                      resetAt,
                      ...(autoResume === undefined ? {} : { autoResume }),
                    },
                  },
                });
                if (result._tag === "Failure") throw squashAtomCommandFailure(result);
              }),
            );
          },
          onContinue: async (modelSelection) => {
            await Promise.all(
              workers.map(async (worker) => {
                const workerRunId = worker.latestRun?.runId;
                if (!workerRunId) return;
                const result = await startTurn({
                  environmentId: worker.environmentId,
                  input: {
                    threadId: worker.id,
                    manualContinuationOfRunId: workerRunId,
                    modelSelection,
                    message: {
                      messageId: newMessageId(),
                      role: "user",
                      text: LIMIT_CONTINUATION_PROMPT,
                      attachments: [],
                    },
                    runtimeMode: worker.runtimeMode,
                    interactionMode: worker.interactionMode,
                    dispatchMode: "start",
                  },
                });
                if (result._tag === "Failure") throw squashAtomCommandFailure(result);
              }),
            );
          },
        }
      : null,
  );
  return item ? <ComposerBannerStack items={[item]} detached /> : null;
}
