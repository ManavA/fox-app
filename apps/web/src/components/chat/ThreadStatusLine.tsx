import { isIndefiniteSnooze, snoozeWakeLabel } from "@t3tools/client-runtime/state/thread-settled";
import { useGT, useLocale, useMessages } from "gt-react";
import { AlarmClockIcon, CheckCircle2Icon } from "lucide-react";
import type { ReactNode } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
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

export function RunningThreadStatusLine({
  startedAt,
  environmentId,
  model,
  usedTokens,
  stopShortcut,
  inline = false,
}: {
  readonly startedAt: string | null;
  readonly environmentId: EnvironmentId;
  readonly model: string;
  readonly usedTokens: number | undefined;
  readonly stopShortcut: string | null;
  readonly inline?: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const tokens = usedTokens === undefined ? null : formatContextWindowTokens(usedTokens, locale);
  if (inline) {
    return (
      <>
        {startedAt ? (
          <Popover>
            <PopoverTrigger render={<ComposerControl size="xs" aria-label={gt`Elapsed time`} />}>
              <span
                ref={tickTextContent(
                  () => formatWorkingTimerNow(startedAt, environmentId, m),
                  true,
                )}
              />
            </PopoverTrigger>
            <PopoverPopup side="top" {...composerFloatingLayerProps}>
              <PopoverTitle>{gt`Elapsed time`}</PopoverTitle>
              {gt`Started at ${{ time: new Intl.DateTimeFormat(locale, { timeStyle: "medium" }).format(new Date(startedAt)) }}`}
            </PopoverPopup>
          </Popover>
        ) : null}
        {usedTokens === undefined || tokens === null ? null : (
          <Popover>
            <PopoverTrigger render={<ComposerControl size="xs" />}>
              {gt`${{ tokens }} tokens`}
            </PopoverTrigger>
            <PopoverPopup side="top" {...composerFloatingLayerProps}>
              <PopoverTitle>{gt`Context usage`}</PopoverTitle>
              {gt`${{ tokens: new Intl.NumberFormat(locale).format(usedTokens) }} tokens`}
            </PopoverPopup>
          </Popover>
        )}
      </>
    );
  }
  if (!startedAt && !model && tokens === null && !stopShortcut) return null;
  return (
    <div className="flex min-w-0 flex-wrap gap-x-2 px-1 pb-2 font-mono text-xs text-muted-foreground tabular-nums">
      {startedAt ? (
        <span
          ref={tickTextContent(() => formatWorkingTimerNow(startedAt, environmentId, m), true)}
        />
      ) : null}
      {model ? <span>{model}</span> : null}
      {tokens === null ? null : <span>{gt`${{ tokens }} tokens`}</span>}
      {stopShortcut ? <span>{gt`${{ shortcut: stopShortcut }} to stop`}</span> : null}
    </div>
  );
}
