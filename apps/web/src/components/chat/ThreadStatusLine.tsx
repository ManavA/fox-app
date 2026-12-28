import { isIndefiniteSnooze, snoozeWakeLabel } from "@t3tools/client-runtime/state/thread-settled";
import { useGT, useLocale, useMessages } from "gt-react";
import { commandDisplayText } from "@t3tools/client-runtime/work-log/command-label";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { formatReadToolLabel } from "@t3tools/shared/toolActivityCopy";
import { useQuietThreadVisibleTurnItemsValue } from "../../state/entities";
import { selectLiveActivityFallback } from "./threadSelections";
import { agentActivityText, shortAgentActivityText, useAgentActivity } from "../AgentActivityLine";
import { AlarmClockIcon, CheckCircle2Icon } from "lucide-react";
import type { ReactNode } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import type { EnvironmentId, RunId } from "@t3tools/contracts/baseSchemas";
import { formatContextWindowTokens } from "../../lib/contextWindow";
import { tickTextContent } from "../../lib/tickTextContent";
import { formatWorkingTimerNow } from "./TimelineWorkGroupRows.logic";
import { InlineButton } from "../ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { composerFloatingLayerProps } from "./composerEventScope";
import { ComposerControl } from "./ComposerControl";

export function ThreadStatusLine(props: {
  readonly icon: ReactNode;
  readonly label: string;
  readonly actionLabel: string;
  readonly actionDisabled?: boolean;
  readonly onAction: () => void;
  // Set for clock-dependent labels to trigger updates.
  readonly clockMinute?: string;
}) {
  return (
    <div
      data-chat-thread-status-line="true"
      className="mx-auto flex w-full min-w-0 max-w-(--chat-content-max-width) items-center gap-1.5 px-1 pb-2 text-muted-foreground text-xs [&_svg]:size-3.5 [&_svg]:shrink-0"
    >
      {props.icon}
      <span className="min-w-0 truncate">{props.label}</span>
      <span aria-hidden="true">·</span>
      <InlineButton disabled={props.actionDisabled} onClick={props.onAction}>
        {props.actionLabel}
      </InlineButton>
    </div>
  );
}

export function SnoozedThreadStatusLine(props: {
  readonly snoozedUntil: string | null;
  readonly isUnsnoozing: boolean;
  readonly actionDisabled: boolean;
  readonly onAction: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const nowMinute = useNowMinute();
  // Same rounding as the sidebar's snoozed shelf, so both read the same hour.
  const snoozeNow = `${nowMinute}:00.000Z`;
  const snoozeWake =
    props.snoozedUntil &&
    !isIndefiniteSnooze(props.snoozedUntil) &&
    Date.parse(props.snoozedUntil) > Date.parse(snoozeNow)
      ? snoozeWakeLabel(props.snoozedUntil, { now: snoozeNow }, messages)
      : null;
  return (
    <ThreadStatusLine
      icon={<AlarmClockIcon />}
      label={
        snoozeWake
          ? gt`Snoozed, ${{ remaining: snoozeWake }} left`
          : gt({ context: "thread status" })`Snoozed`
      }
      clockMinute={nowMinute}
      actionLabel={props.isUnsnoozing ? gt`Waking...` : gt`Wake now`}
      actionDisabled={props.actionDisabled}
      onAction={props.onAction}
    />
  );
}

export function SettledThreadStatusLine(props: {
  readonly settledAt: string | null;
  readonly isUnsettling: boolean;
  readonly actionDisabled: boolean;
  readonly onAction: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const nowMinute = useNowMinute();
  const nowMs = Date.parse(`${nowMinute}:00.000Z`);
  return (
    <ThreadStatusLine
      icon={<CheckCircle2Icon />}
      label={
        props.settledAt
          ? gt`Settled ${{ time: formatRelativeTimeLabel(props.settledAt, messages, nowMs) }}`
          : gt({ context: "thread status" })`Settled`
      }
      clockMinute={nowMinute}
      actionLabel={props.isUnsettling ? gt`Un-settling...` : gt`Un-settle`}
      actionDisabled={props.actionDisabled}
      onAction={props.onAction}
    />
  );
}

type LiveChatActivityProps = {
  readonly threadRef: ScopedThreadRef | null;
  readonly environmentId: EnvironmentId;
  readonly startedAt: string | null;
  readonly stopShortcut: string | null;
  readonly status: string | null;
  readonly detailThreadRef: ScopedThreadRef | null;
  readonly runId: RunId | null;
};

function useLiveChatActivity(props: LiveChatActivityProps, short: boolean) {
  const gt = useGT();
  const messages = useMessages();
  const streamed = useAgentActivity(
    props.status === null ? props.threadRef : null,
    props.startedAt === null ? 0 : Date.parse(props.startedAt),
  );
  const selectActivity = (rows: Parameters<typeof selectLiveActivityFallback>[0]) =>
    selectLiveActivityFallback(rows, props.runId);
  const fallback = useQuietThreadVisibleTurnItemsValue(
    props.status === null && props.runId !== null ? props.detailThreadRef : null,
    selectActivity,
  );
  if (props.status !== null) return props.status;
  if (fallback?.kind === "answer") return gt`Writing the answer`;
  if (fallback?.kind === "helper") return gt`Waiting for an agent`;
  if (fallback?.kind === "read") return formatReadToolLabel(fallback.text, 0, messages);
  const line =
    fallback?.kind === "thinking" && streamed?.kind !== "thinking"
      ? fallback
      : (streamed ?? fallback);
  if (line === null) return gt`Working`;
  const text = line.text.trim();
  const command = commandDisplayText(text);
  if (short)
    return line.kind === "command" ? `$ ${command}` : shortAgentActivityText(line, messages);
  switch (line.kind) {
    case "command":
      return gt`Running ${{ command }}`;
    case "thinking":
      return text ? gt`Thinking · ${{ text }}` : gt`Thinking`;
    case "edit":
      return text ? gt`Editing ${{ file: text }}` : gt`Editing`;
    case "output":
      return gt`Running command`;
    case "tool":
      return agentActivityText(line, messages);
  }
}

export function LiveChatActivitySummary(props: LiveChatActivityProps) {
  return useLiveChatActivity(props, true);
}

export function LiveChatActivity(
  props: LiveChatActivityProps & {
    terminal?: boolean;
    usedTokens?: number | undefined;
    onStop?: (() => void) | undefined;
  },
) {
  const gt = useGT();
  const messages = useMessages();
  const label = useLiveChatActivity(props, false);
  const { startedAt } = props;
  const locale = useLocale();
  if (props.terminal) {
    const tokens =
      props.usedTokens === undefined ? null : formatContextWindowTokens(props.usedTokens, locale);
    return (
      <div data-testid="chat-live-activity" data-terminal-activity="">
        <span data-terminal-activity-mark aria-hidden />
        <span dir="auto">{label}</span>
        {startedAt !== null || tokens !== null || props.onStop ? (
          <span className="text-muted-foreground">
            {" ("}
            {startedAt !== null ? (
              <span
                ref={tickTextContent(
                  () => formatWorkingTimerNow(startedAt, props.environmentId, messages),
                  true,
                )}
              />
            ) : null}
            {tokens === null ? null : (
              <>
                {startedAt !== null ? " · " : ""}
                {gt`↓ ${{ tokens }} tokens`}
              </>
            )}
            {props.onStop ? (
              <>
                {startedAt !== null || tokens !== null ? " · " : ""}
                <button type="button" className="hover:underline" onClick={props.onStop}>
                  {props.stopShortcut ? gt`${{ shortcut: props.stopShortcut }} to stop` : gt`Stop`}
                </button>
              </>
            ) : null}
            {")"}
          </span>
        ) : null}
      </div>
    );
  }
  return (
    <div
      data-testid="chat-live-activity"
      className="flex min-w-0 items-center gap-1.5 px-1 pb-1.5 text-xs text-muted-foreground tabular-nums"
    >
      <span aria-hidden="true">*</span>
      <span dir="auto" className="min-w-0 truncate">
        {label}
      </span>
      {startedAt === null ? null : (
        <>
          <span aria-hidden="true">·</span>
          <span
            className="shrink-0"
            ref={tickTextContent(
              () => formatWorkingTimerNow(startedAt, props.environmentId, messages),
              true,
            )}
          />
        </>
      )}
      {props.stopShortcut ? (
        <span className="shrink-0">· {gt`${{ shortcut: props.stopShortcut }} to stop`}</span>
      ) : null}
    </div>
  );
}

export function ComposerTokenCount({ usedTokens }: { readonly usedTokens: number | undefined }) {
  const gt = useGT();
  const locale = useLocale();
  if (usedTokens === undefined) return null;
  const tokens = formatContextWindowTokens(usedTokens, locale);
  return (
    <Popover>
      <PopoverTrigger render={<ComposerControl size="xs" />}>
        {gt`${{ tokens }} tokens`}
      </PopoverTrigger>
      <PopoverPopup side="top" {...composerFloatingLayerProps}>
        <PopoverTitle>{gt`Context usage`}</PopoverTitle>
        {gt`${{ tokens: new Intl.NumberFormat(locale).format(usedTokens) }} tokens`}
      </PopoverPopup>
    </Popover>
  );
}
