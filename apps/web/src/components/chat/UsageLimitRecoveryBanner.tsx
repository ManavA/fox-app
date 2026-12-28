import { msg, useGT, useMessages } from "gt-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { MessageResolver } from "~/i18n/messages";
import type { RunId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { OrchestrationV2LimitRecoveryUpdate } from "@t3tools/contracts/orchestrationV2";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { GaugeIcon } from "lucide-react";
import { useState } from "react";
import { Button } from "../ui/button";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { toastManager } from "../ui/toast";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";

type RecoveryProps = {
  runId: RunId;
  agent: string;
  resetAt: string | null;
  waitAt: string | null;
  canOperate: boolean;
  waiting: boolean;
  timestampFormat: TimestampFormat;
  choices: ReadonlyArray<{ name: string; selection: ModelSelection }>;
  onContinue: (selection: ModelSelection) => Promise<void>;
  onChange: (recovery: OrchestrationV2LimitRecoveryUpdate) => Promise<void>;
};

export function useUsageLimitRecoveryBannerItem(
  props: RecoveryProps | null,
  providedResolve?: MessageResolver,
): ComposerBannerStackItem | null {
  const currentMessages = useMessages();
  const resolve = providedResolve ?? currentMessages;
  if (props === null) return null;
  const { agent, resetAt, runId } = props;
  const time = resetAt
    ? formatUpcomingTimestamp(resetAt, props.timestampFormat, undefined, undefined, resolve)
    : null;
  return {
    id: `usage-limit-recovery:${runId}`,
    variant: "warning",
    group: "environment",
    icon: <GaugeIcon />,
    title:
      time === null
        ? resolve(msg`${{ agent }} reached its limit.`)
        : resolve(msg`${{ agent }} reached its limit until ${{ time }}.`),
    actions: props.canOperate ? <RecoveryActions key={runId} {...props} /> : null,
  };
}

async function runRecoveryAction(
  action: () => Promise<void>,
  m: MessageResolver,
  finish: () => void,
) {
  try {
    await action();
  } catch (cause) {
    toastManager.add({
      type: "error",
      title: m(msg("Could not continue the chat")),
      description: thrownErrorMessage(cause, m) ?? m(msg("An error occurred.")),
    });
  } finally {
    finish();
  }
}

function RecoveryActions({ runId, waitAt, waiting, choices, onChange, onContinue }: RecoveryProps) {
  const m = useMessages();
  const gt = useGT();
  const [pending, setPending] = useState(false);
  function act(action: () => Promise<void>) {
    setPending(true);
    return runRecoveryAction(action, m, () => setPending(false));
  }
  return (
    <span className="flex flex-wrap items-center gap-1">
      {choices.slice(0, 4).map(({ name, selection }, index) => (
        <Button
          key={selection.instanceId}
          size="xs"
          variant={index === 0 ? "secondary" : "ghost"}
          disabled={pending}
          onClick={() => void act(() => onContinue(selection))}
        >
          {gt`Continue with ${{ name }}`}
        </Button>
      ))}
      {waitAt !== null ? (
        <Button
          size="xs"
          variant="ghost"
          disabled={pending}
          onClick={() => void act(() => onChange({ runId, resetAt: waitAt, autoResume: !waiting }))}
        >
          {waiting ? gt`Cancel wait` : gt`Wait`}
        </Button>
      ) : null}
    </span>
  );
}
