import { useNowAfter } from "../../state/threadList.ts";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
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
import { msg } from "gt-i18n";
import { useState } from "react";
import { Text, View } from "nitro-ui-renderer";
import { useMessages } from "../../i18n/messages.ts";
import { randomUUID } from "../../platform/native.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { threadEnvironment } from "../../state/threads.ts";
import { Pressable } from "../../ui/Pressable.tsx";
import { colorWithAlpha, useTheme } from "../../ui/theme.ts";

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
  const theme = useTheme();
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
    ? (swarmLimitContinuationState(workers, providers, now, m(msg("Agent group"))) ?? ownState)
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
    try {
      await Promise.all(
        (workers ?? [thread]).map(async (worker) => {
          const runId = worker.latestRun?.runId;
          const workerWaitAt = threadLimitWaitAt(worker, now);
          if (!runId || (selection === null && workerWaitAt === null)) return;
          const result =
            selection === null
              ? await runAtomCommand(appAtomRegistry, threadEnvironment.updateMetadata, {
                  environmentId: worker.environmentId ?? environmentId,
                  input: {
                    threadId: worker.id,
                    limitRecovery: { runId, resetAt: workerWaitAt!, autoResume: !waiting },
                  },
                })
              : await runAtomCommand(appAtomRegistry, threadEnvironment.startTurn, {
                  environmentId: worker.environmentId ?? environmentId,
                  input: {
                    threadId: worker.id,
                    creationSource: "mobile",
                    manualContinuationOfRunId: runId,
                    modelSelection: selection,
                    message: {
                      messageId: MessageId.make(randomUUID()),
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
    } catch (cause) {
      setError(errorDisplayMessage(cause, m) ?? m(msg("Could not continue the chat")));
    } finally {
      setPending(false);
    }
  }

  return (
    <View
      layout={{ gap: 4, padding: 12, borderWidth: 1 }}
      style={{
        background: theme.screen,
        borderColor: colorWithAlpha(theme.warningForeground, 0.25),
        cornerRadius: 12,
      }}
    >
      <Text fontSize={14} color={theme.warningForeground}>
        {time === null
          ? free
            ? m(msg`The free limit of ${{ agent }} is used up. All free models share it.`)
            : m(msg`${{ agent }} reached its limit.`)
          : m(msg`${{ agent }} reached its limit until ${{ time }}.`)}
      </Text>
      {canOperate &&
      thread.settledOverride !== "settled" &&
      !thread.hasPendingApprovals &&
      !thread.hasPendingUserInput ? (
        <View layout={{ flexDirection: "row", flexWrap: "wrap", columnGap: 12 }}>
          {choices.slice(0, 4).map(({ name, selection }) => (
            <RecoveryAction
              key={selection.instanceId}
              disabled={pending}
              onPress={() => void act(selection)}
              label={m(msg`Continue with ${{ name }}`)}
            />
          ))}
          {waitAt ? (
            <RecoveryAction
              disabled={pending}
              onPress={() => void act(null)}
              label={waiting ? m(msg("Cancel wait")) : m(msg("Wait"))}
            />
          ) : null}
        </View>
      ) : null}
      {error ? (
        <Text fontSize={14} color={theme.warningForeground}>
          {error}
        </Text>
      ) : null}
    </View>
  );
}

function RecoveryAction(props: {
  readonly label: string;
  readonly disabled: boolean;
  readonly onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <Pressable
      onPress={props.onPress}
      disabled={props.disabled}
      layout={{ minHeight: 44, justifyContent: "center" }}
    >
      <Text
        fontSize={14}
        fontWeight="medium"
        color={props.disabled ? theme.muted : theme.primaryText}
      >
        {props.label}
      </Text>
    </Pressable>
  );
}
