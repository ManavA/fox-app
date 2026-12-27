import {
  turnItemDetailRevision,
  turnItemNeedsDetailFetch,
  turnItemOutputText,
  fileReadExcerpt,
} from "@t3tools/client-runtime/work-log/item-detail";
import { toolGroupAction } from "@t3tools/client-runtime/work-log/presentation";
import type { CommandOutputView } from "@t3tools/client-runtime/state/command-output";
import {
  appendTerminalOutput,
  EMPTY_TERMINAL_OUTPUT,
  TERMINAL_PALETTES,
  terminalOutputSpans,
} from "@t3tools/shared/terminalOutput";
import { formatWholeSecondsDuration } from "@t3tools/shared/orchestrationTimingCopy";
import * as DateTime from "effect/DateTime";
import { part, plural, T, useGT, useMessages, Var } from "gt-react";
import { lazy, Suspense, use, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useSyncLayout } from "@legendapp/list/react";

import { useRenderedAppearance } from "../../hooks/useTheme";
import { observeResize } from "../../lib/observeResize";
import { tickTextContent } from "../../lib/tickTextContent";
import { toolCallDiff } from "../../lib/toolCallDiff";
import { cn } from "../../lib/utils";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useTurnItemDetail } from "../../state/queries";
import { useEnvironmentQuery } from "../../state/query";
import { InlineButton } from "../ui/button";
import { useCommandOutputStreaming } from "./CommandOutputPanel";
import type { OpenChatDetail } from "./MessagesTimeline.logic";
import { outputExcerpt } from "./TimelineStepRow.logic";
import { TimelineRowCtx, type TimelineWorkEntry } from "./timelineRowContext";
import { formatWorkingTimerNow } from "./TimelineWorkGroupRows.logic";

const InlineDiff = lazy(() => import("./InlineDiff"));

const OUTPUT_LINES = { head: 2, tail: 3 };
const stepBodyClassName = "ms-7.5 mb-1 min-w-0";
const outputClassName =
  "font-mono text-(length:--font-size-code,var(--text-xs)) leading-normal whitespace-pre-wrap wrap-anywhere select-text text-secondary-label";

function useStepItem(entry: TimelineWorkEntry) {
  const ctx = use(TimelineRowCtx);
  const projected = entry.projectedItem;
  const fetches =
    projected !== undefined &&
    entry.toolLifecycleStatus !== "inProgress" &&
    (projected.item.type === "file_change" || turnItemNeedsDetailFetch(projected.item));
  const detail = useTurnItemDetail(
    fetches
      ? {
          environmentId: ctx.activeThreadEnvironmentId,
          threadId: projected.sourceThreadId,
          itemId: projected.sourceItemId,
          revision: turnItemDetailRevision(projected.item),
        }
      : null,
    ctx.turnItemSource?.detail,
  );
  const fetched = detail.data?.item;
  return fetched?.type === projected?.item.type ? fetched : projected?.item;
}

function TerminalText({ text }: { text: string }) {
  const palette = TERMINAL_PALETTES[useRenderedAppearance()];
  return terminalOutputSpans(text, palette).map((span, index) =>
    span.style === null ? (
      span.text
    ) : (
      // oxlint-disable-next-line react/no-array-index-key -- spans never reorder and are rebuilt on each update
      <span key={index} style={span.style}>
        {span.text}
      </span>
    ),
  );
}

function CommandStepOutput({
  entry,
  onExpand,
}: {
  entry: TimelineWorkEntry;
  onExpand: () => void;
}) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const projected = entry.projectedItem;
  const running = entry.toolLifecycleStatus === "inProgress";
  const streams = useCommandOutputStreaming(ctx.activeThreadEnvironmentId);
  const input =
    projected && running
      ? { threadId: projected.sourceThreadId, itemId: projected.sourceItemId }
      : null;
  const live = useEnvironmentQuery<CommandOutputView, unknown>(
    input === null
      ? null
      : ctx.turnItemSource
        ? (ctx.turnItemSource.commandOutput?.(input) ?? null)
        : streams
          ? orchestrationEnvironment.v2.commandOutput({
              environmentId: ctx.activeThreadEnvironmentId,
              input,
            })
          : null,
  );
  const item = useStepItem(entry);
  const settled = item ? turnItemOutputText(item) : null;
  const text = running
    ? (live.data?.output.text ?? "")
    : settled
      ? appendTerminalOutput(EMPTY_TERMINAL_OUTPUT, settled).text
      : "";
  if (!text.trim()) return null;
  const { head, hidden, tail } = outputExcerpt(text, OUTPUT_LINES);
  return (
    <div className={cn(stepBodyClassName, outputClassName)}>
      <TerminalText text={head} />
      {hidden > 0 ? (
        <>
          <div>
            <InlineButton tone="muted" onClick={onExpand}>
              {gt`${plural(
                { count: hidden },
                {
                  one: part`Show ${{ count: hidden }} more line`,
                  other: part`Show ${{ count: hidden }} more lines`,
                },
              )}`}
            </InlineButton>
          </div>
          <TerminalText text={tail} />
        </>
      ) : null}
    </div>
  );
}

/** Long content shows its start and opens in place. */
function Clamped({ open, children }: { open: boolean; children: ReactNode }) {
  const gt = useGT();
  const box = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(open);
  const [clipped, setClipped] = useState(false);
  const syncLayout = useSyncLayout();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- only layout knows whether the content is cut off
  useLayoutEffect(() => {
    const element = box.current;
    if (!element || expanded) return;
    const measure = () => setClipped(element.scrollHeight > element.clientHeight + 1);
    measure();
    const content = element.firstElementChild;
    return observeResize(content ? [element, content] : element, measure);
  }, [expanded]);
  return (
    <>
      <div
        ref={box}
        className={cn(
          !expanded && "max-h-64 overflow-hidden",
          !expanded && clipped && "mask-b-from-80% mask-b-to-100%",
        )}
      >
        <div>{children}</div>
      </div>
      {clipped || (expanded && !open) ? (
        <InlineButton
          tone="muted"
          className="mt-0.5"
          aria-expanded={expanded}
          onClick={() => {
            setExpanded(!expanded);
            syncLayout();
          }}
        >
          {expanded ? gt`Show less` : gt`Show more`}
        </InlineButton>
      ) : null}
    </>
  );
}

function FileStepDiff({ entry, detail }: { entry: TimelineWorkEntry; detail: OpenChatDetail }) {
  const { workspaceRoot } = use(TimelineRowCtx);
  const m = useMessages();
  const item = useStepItem(entry);
  if (item?.type !== "file_change") return null;
  const { patch } = toolCallDiff(item, workspaceRoot, m);
  if (!patch?.trim()) return null;
  return (
    <div className={stepBodyClassName} data-thread-find-ignore="">
      <Clamped open={detail === "everything"}>
        <div className="overflow-hidden rounded-md border border-border/60">
          <Suspense fallback={<pre className={cn(outputClassName, "p-2")}>{patch}</pre>}>
            <InlineDiff
              patch={patch}
              fallback={<pre className={cn(outputClassName, "p-2")}>{patch}</pre>}
            />
          </Suspense>
        </div>
      </Clamped>
    </div>
  );
}

/** What a step shows under its line before the reader opens it. */
export function StepPreview({
  entry,
  detail,
  onExpand,
}: {
  entry: TimelineWorkEntry;
  detail: OpenChatDetail;
  onExpand: () => void;
}) {
  switch (entry.projectedItem?.item.type) {
    case "command_execution":
      return <CommandStepOutput entry={entry} onExpand={onExpand} />;
    case "file_change":
      return <FileStepDiff entry={entry} detail={detail} />;
    default:
      return null;
  }
}

function ReadLineCount({ entry }: { entry: TimelineWorkEntry }) {
  const gt = useGT();
  const item = useStepItem(entry);
  const count = item ? fileReadExcerpt(item)?.lines.length : undefined;
  if (count === undefined) return null;
  return gt`${plural({ count }, { one: part`${{ count }} line`, other: part`${{ count }} lines` })}`;
}

/** The step's result and how long it took, at the end of its line. */
export function StepResult({ entry }: { entry: TimelineWorkEntry }) {
  const gt = useGT();
  const m = useMessages();
  const { activeThreadEnvironmentId } = use(TimelineRowCtx);
  const item = entry.projectedItem?.item;
  if (!item) return null;
  const startedAt = item.startedAt ? DateTime.formatIso(item.startedAt) : null;
  const elapsed =
    item.startedAt && item.completedAt
      ? DateTime.toEpochMillis(item.completedAt) - DateTime.toEpochMillis(item.startedAt)
      : null;
  const results =
    (item.type === "file_search" || item.type === "web_search") && item.results !== undefined
      ? item.results.length
      : null;
  const changes = item.type === "file_change" ? item : null;
  return (
    <span className="flex shrink-0 items-baseline gap-2 text-xs text-muted-foreground tabular-nums">
      {toolGroupAction(entry) === "read" ? <ReadLineCount entry={entry} /> : null}
      {results !== null
        ? gt`${plural({ count: results }, { one: part`${{ count: results }} result`, other: part`${{ count: results }} results` })}`
        : null}
      {changes?.additions !== undefined || changes?.deletions !== undefined ? (
        <span
          role="group"
          aria-label={gt`${{ additions: changes.additions ?? 0 }} additions, ${{ deletions: changes.deletions ?? 0 }} deletions`}
        >
          {changes.additions ? (
            <span aria-hidden className="text-diff-addition">
              +{changes.additions}
            </span>
          ) : null}
          {changes.additions && changes.deletions ? " " : null}
          {changes.deletions ? (
            <span aria-hidden className="text-diff-deletion">
              -{changes.deletions}
            </span>
          ) : null}
        </span>
      ) : null}
      {item.type === "command_execution" && item.exitCode !== undefined && item.exitCode !== 0 ? (
        <span className="font-mono text-destructive-foreground">
          <T>
            exit <Var>{item.exitCode}</Var>
          </T>
        </span>
      ) : null}
      {entry.toolLifecycleStatus === "inProgress" && startedAt ? (
        <span
          ref={tickTextContent(
            () => formatWorkingTimerNow(startedAt, activeThreadEnvironmentId, m),
            true,
          )}
        />
      ) : elapsed !== null && elapsed >= 1_000 ? (
        <span>{formatWholeSecondsDuration(elapsed, m)}</span>
      ) : null}
    </span>
  );
}

export function StepThought({ detail, children }: { detail: OpenChatDetail; children: ReactNode }) {
  return <Clamped open={detail === "everything"}>{children}</Clamped>;
}

/** A step's line with what it acted on set in code, so verbs and targets read apart. */
export function StepLabel({ label, target }: { label: string; target: string | null }) {
  const at = target ? label.indexOf(target) : -1;
  if (!target || at === -1) return label;
  return (
    <>
      {label.slice(0, at)}
      <span className="font-mono text-foreground">{target}</span>
      {label.slice(at + target.length)}
    </>
  );
}
