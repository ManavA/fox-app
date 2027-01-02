import { useNowAfter } from "../../lib/clock";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  swarmLimitContinuationState,
  threadLimitContinuationState,
  threadLimitWaitAt,
} from "@t3tools/client-runtime/state/thread-execution";
import { MessageId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ServerProvider } from "@t3tools/contracts/server";
import { LIMIT_CONTINUATION_PROMPT } from "@t3tools/shared/usageLimits";
import { useMessages, useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { uuidv4 } from "../../lib/uuid";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";

export function UsageLimitRecoveryCard({
  thread,
  environmentId,
  providers = [],
  workers,
  canOperate = true,
}: {
  thread: EnvironmentThreadShell;
  environmentId: EnvironmentId;
  providers?: ReadonlyArray<ServerProvider>;
  workers?: ReadonlyArray<EnvironmentThreadShell>;
  canOperate?: boolean;
}) {
  const m = useMessages();
  const gt = useGT();
  const updateMetadata = useAtomCommand(threadEnvironment.updateMetadata);
  const startTurn = useAtomCommand(threadEnvironment.startTurn);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const now = useNowAfter(
    thread.runtime?.usageLimitResetAt ? Date.parse(thread.runtime.usageLimitResetAt) : null,
  );
  const runId = thread.latestRun?.runId;
  if (
    thread.runtime?.status !== "failed" ||
    thread.runtime.lastErrorClass !== "usage_limit" ||
    !runId
  )
    return null;

  const ownState = threadLimitContinuationState(thread, providers, now);
  const state = workers
    ? (swarmLimitContinuationState(workers, providers, now, gt`Agent group`) ?? ownState)
    : ownState;
  const { agent, free, resetAt, waitAt, waiting, choices } = state;
  const time =
    resetAt === null
      ? null
      : new Date(resetAt).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

  async function act(selection: ModelSelection | null) {
    if (!runId || (selection === null && waitAt === null)) return;
    setPending(true);
    setError(null);
    await Promise.all(
      (workers ?? [thread]).map(async (worker) => {
        const runId = worker.latestRun?.runId;
        const workerWaitAt = threadLimitWaitAt(worker, now);
        if (!runId || (selection === null && workerWaitAt === null)) return;
        const result =
          selection === null
            ? await updateMetadata({
                environmentId: worker.environmentId ?? environmentId,
                input: {
                  threadId: worker.id,
                  limitRecovery: { runId, resetAt: workerWaitAt!, autoResume: !waiting },
                },
              })
            : await startTurn({
                environmentId: worker.environmentId ?? environmentId,
                input: {
                  threadId: worker.id,
                  creationSource: "mobile",
                  manualContinuationOfRunId: runId,
                  modelSelection: selection,
                  message: {
                    messageId: MessageId.make(uuidv4()),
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
    )
      .catch((cause: unknown) => {
        setError(errorDisplayMessage(cause, m) ?? gt`Could not continue the chat`);
      })
      .finally(() => setPending(false));
  }

  return (
    <View className="mx-3 mb-2 gap-1 rounded-xl border border-warning-foreground/25 bg-screen p-3">
      <Text className="text-sm text-warning-foreground">
        {time === null
          ? free
            ? gt`The free limit of ${{ agent }} is used up. All free models share it.`
            : gt`${{ agent }} reached its limit.`
          : gt`${{ agent }} reached its limit until ${{ time }}.`}
      </Text>
      {canOperate &&
      thread.settledOverride !== "settled" &&
      !thread.hasPendingApprovals &&
      !thread.hasPendingUserInput ? (
        <View className="flex-row flex-wrap gap-2">
          {choices.slice(0, 4).map(({ name, selection }) => (
            <Pressable
              key={selection.instanceId}
              accessibilityRole="button"
              disabled={pending}
              onPress={() => void act(selection)}
              className="min-h-11 justify-center px-2"
            >
              <Text className="text-sm text-accent">{gt`Continue with ${{ name }}`}</Text>
            </Pressable>
          ))}
          {waitAt ? (
            <Pressable
              accessibilityRole="button"
              disabled={pending}
              onPress={() => void act(null)}
              className="min-h-11 justify-center px-2"
            >
              <Text className="text-sm text-accent">{waiting ? gt`Cancel wait` : gt`Wait`}</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
      {error ? <Text className="text-sm text-destructive">{error}</Text> : null}
    </View>
  );
}
