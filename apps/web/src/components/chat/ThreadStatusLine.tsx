import { WORKSPACE_PREPARATION_INPUT } from "@t3tools/client-runtime/state/turn-item-presentation";
import { observeVisibleAnimation } from "../../lib/visibleAnimation";
import { WorkingMark } from "../ui/working-mark";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { snoozeRemainingLabel } from "@t3tools/client-runtime/state/thread-settled";
import { useGT, useLocale, useMessages } from "gt-react";
import { commandDisplayText } from "@t3tools/client-runtime/work-log/command-label";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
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
  const label =
    snoozeRemainingLabel(props.snoozedUntil, { now: `${nowMinute}:00.000Z` }, messages) ??
    gt({ context: "thread status" })`Snoozed`;
  return (
    <ThreadStatusLine
      icon={<AlarmClockIcon />}
      label={label}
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
          ? gt`Done ${{ time: formatRelativeTimeLabel(props.settledAt, messages, nowMs) }}`
          : gt({ context: "thread status" })`Done`
      }
      clockMinute={nowMinute}
      actionLabel={props.isUnsettling ? gt`Moving back...` : gt`Not done`}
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
  const latest = useAgentActivity(
    props.status === null ? props.threadRef : null,
    props.startedAt === null ? 0 : Date.parse(props.startedAt),
  );
  // Fox's own step before the turn stays the latest line until the agent reports one.
  const streamed =
    latest?.kind === "command" && latest.text === "Preparing workspace" ? null : latest;
  const selectActivity = (rows: Parameters<typeof selectLiveActivityFallback>[0]) =>
    selectLiveActivityFallback(rows, props.runId);
  const fallback = useQuietThreadVisibleTurnItemsValue(
    props.status === null && props.runId !== null ? props.detailThreadRef : null,
    selectActivity,
  );
  if (props.status !== null) return props.status;
  if (fallback?.kind === "answer") return gt`Writing the answer`;
  if (fallback?.kind === "helper") return gt`Waiting for an agent`;
  const line =
    (fallback?.kind === "thinking" && streamed?.kind !== "thinking") ||
    // The chat knows the steps before this one, so it can name the app better.
    (fallback?.kind === "tool" && streamed?.kind === "tool" && fallback.text === streamed.text)
      ? fallback
      : (streamed ?? fallback);
  if (line === null) return gt`Working`;
  const text = line.text.trim();
  if (line.kind === "command" && text === WORKSPACE_PREPARATION_INPUT)
    return gt`Preparing the workspace`;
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
    onStop?: (() => void) | undefined;
  },
) {
  const gt = useGT();
  const messages = useMessages();
  const label = useLiveChatActivity(props, false);
  const touch = useMediaQuery("(pointer: coarse), (max-width: 639px)");
  const { startedAt } = props;
  if (props.terminal) {
    return (
      <div data-testid="chat-live-activity" data-terminal-activity="">
        <span ref={observeVisibleAnimation} data-terminal-activity-mark aria-hidden />
        <span dir="auto" className="min-w-0 truncate">
          {label.replace(/[.…]+$/u, "")}…
        </span>
        {startedAt !== null || props.onStop ? (
          <span className="shrink-0 whitespace-nowrap text-muted-foreground">
            {"("}
            {startedAt !== null ? (
              <span
                ref={tickTextContent(
                  () => formatWorkingTimerNow(startedAt, props.environmentId, messages),
                  true,
                )}
              />
            ) : null}
            {props.onStop ? (
              <>
                {startedAt !== null ? " · " : ""}
                <button
                  type="button"
                  aria-label={gt`Stop generation`}
                  className="hover:underline"
                  onClick={props.onStop}
                >
                  {props.stopShortcut && !touch
                    ? gt`${{ shortcut: props.stopShortcut.toLowerCase() }} to stop`
                    : gt`Stop`}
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
      <WorkingMark className="size-3" />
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
      {props.stopShortcut && !touch ? (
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
