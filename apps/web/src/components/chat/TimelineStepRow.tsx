import {
  commandTestCounts,
  turnItemDetailRevision,
  turnItemNeedsDetailFetch,
  turnItemOutputText,
  fileReadExcerpt,
} from "@t3tools/client-runtime/work-log/item-detail";
import { liveThoughtLine, toolGroupAction } from "@t3tools/client-runtime/work-log/presentation";
import type { CommandOutputView } from "@t3tools/client-runtime/state/command-output";
import { appendTerminalOutput, EMPTY_TERMINAL_OUTPUT } from "@t3tools/shared/terminalOutput";
import { formatWholeSecondsDuration } from "@t3tools/shared/orchestrationTimingCopy";
import * as DateTime from "effect/DateTime";
import { part, plural, T, useGT, useMessages, Var } from "gt-react";
import { ChevronDownIcon, ChevronUpIcon } from "lucide-react";
import { use, useState, type ReactNode } from "react";
import { useSyncLayout } from "@legendapp/list/react";

import { tickTextContent } from "../../lib/tickTextContent";
import { toolCallDiff } from "../../lib/toolCallDiff";
import { cn } from "../../lib/utils";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useTurnItemDetail } from "../../state/queries";
import { useEnvironmentQuery } from "../../state/query";
import { InlineButton } from "../ui/button";
import { CommandOutputText } from "./CommandOutputText";
import { InlineShellCommand } from "./ShellCommandBlock";
import { FileReadStepPreview } from "./FileReadStepPreview";
import { useCommandOutputStreaming } from "./CommandOutputPanel";
import type { OpenChatDetail } from "./MessagesTimeline.logic";
import { StepDiff } from "./DiffFence";
import { stepDiffLines } from "./diffFence";
import { outputExcerpt, outputTail } from "./TimelineStepRow.logic";
import { TerminalLookContext, TimelineRowCtx, type TimelineWorkEntry } from "./timelineRowContext";
import { formatWorkingTimerNow } from "./TimelineWorkGroupRows.logic";

const OUTPUT_LINES = { head: 2, tail: 3 };
const FAILED_OUTPUT_LINES = { head: 4, tail: 8 };
const LIVE_OUTPUT_LINES = 10;
const DIFF_LINES = { normal: 8, everything: 400 };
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

function CommandExcerpt({
  text,
  command,
  inference,
}: {
  readonly text: string;
  readonly command: string | undefined;
  readonly inference: boolean;
}) {
  return (
    <div className="overflow-hidden whitespace-pre" data-command-excerpt="">
      <CommandOutputText text={text} command={command} inference={inference} />
    </div>
  );
}

export function CommandStepOutput({
  entry,
  detail,
  onExpand,
}: {
  entry: TimelineWorkEntry;
  detail: OpenChatDetail | "brief";
  onExpand: () => void;
}) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const terminalLook = use(TerminalLookContext);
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
  const text =
    (running ? live.data?.output.text : undefined) ||
    (settled ? appendTerminalOutput(EMPTY_TERMINAL_OUTPUT, settled).text : "");
  if (!text.trim()) return null;
  const testCounts =
    (entry.toolLifecycleStatus === "completed" || entry.toolLifecycleStatus === "failed") &&
    (detail === "brief" || detail === "normal") &&
    item?.type === "command_execution"
      ? commandTestCounts(item.input, text)
      : null;
  if (testCounts) {
    return (
      <div className={cn(stepBodyClassName, outputClassName)}>
        {gt`${{ passed: testCounts.passed }} passed · ${{ failed: testCounts.failed }} failed`}
      </div>
    );
  }
  const inference = !/\x1b|\u009b/u.test(text);
  const command = item?.type === "command_execution" ? item.input : entry.command;
  if (detail === "brief") {
    return (
      <div className={cn(stepBodyClassName, outputClassName, "truncate")} data-live-output="">
        <CommandOutputText
          text={outputTail(text, 1).tail}
          command={command}
          inference={inference}
        />
      </div>
    );
  }
  if (terminalLook && detail === "normal" && entry.toolLifecycleStatus === "completed") {
    return (
      <div className={cn(stepBodyClassName, outputClassName)}>
        <CommandExcerpt
          text={outputTail(text, OUTPUT_LINES.tail).tail}
          command={command}
          inference={inference}
        />
      </div>
    );
  }
  if (terminalLook && running) {
    const { hidden, tail } = outputTail(text, LIVE_OUTPUT_LINES);
    return (
      <div className={cn(stepBodyClassName, outputClassName)} data-live-output="">
        {hidden > 0 ? <ShowMoreLines count={hidden} earlier onShow={onExpand} /> : null}
        <CommandOutputText text={tail} command={command} inference={inference} />
      </div>
    );
  }
  const { head, hidden, tail } = outputExcerpt(
    text,
    terminalLook && entry.toolLifecycleStatus === "failed" ? FAILED_OUTPUT_LINES : OUTPUT_LINES,
  );
  return (
    <div className={cn(stepBodyClassName, outputClassName)}>
      {running ? (
        <CommandOutputText text={head} command={command} inference={inference} />
      ) : (
        <CommandExcerpt text={head} command={command} inference={inference} />
      )}
      {hidden > 0 ? (
        <>
          <ShowMoreLines count={hidden} onShow={onExpand} />
          {running ? (
            <CommandOutputText text={tail} command={command} inference={inference} />
          ) : (
            <CommandExcerpt text={tail} command={command} inference={inference} />
          )}
        </>
      ) : null}
    </div>
  );
}

/** Opens or folds long content in place. */
function MoreButton({
  expanded,
  children,
  onToggle,
}: {
  expanded?: boolean;
  children: ReactNode;
  onToggle: () => void;
}) {
  const Icon = expanded ? ChevronUpIcon : ChevronDownIcon;
  return (
    <div className="py-0.5 font-sans text-xs terminal-look:font-mono">
      <InlineButton className="max-w-full" aria-expanded={expanded} onClick={onToggle}>
        <Icon className="size-3.5 shrink-0" />
        {children}
      </InlineButton>
    </div>
  );
}

function ShowMoreLines({
  count,
  earlier = false,
  onShow,
}: {
  count: number;
  earlier?: boolean;
  onShow: () => void;
}) {
  const gt = useGT();
  return (
    <MoreButton expanded={false} onToggle={onShow}>
      {earlier
        ? gt`${plural(
            { count },
            {
              one: part`${{ count }} earlier line`,
              other: part`${{ count }} earlier lines`,
            },
          )}`
        : gt`${plural(
            { count },
            {
              one: part`Show ${{ count }} more line`,
              other: part`Show ${{ count }} more lines`,
            },
          )}`}
    </MoreButton>
  );
}

function FileStepDiff({ entry, detail }: { entry: TimelineWorkEntry; detail: OpenChatDetail }) {
  const { workspaceRoot } = use(TimelineRowCtx);
  const gt = useGT();
  const m = useMessages();
  const syncLayout = useSyncLayout();
  const item = useStepItem(entry);
  const [showsAll, setShowsAll] = useState(false);
  if (item?.type !== "file_change") return null;
  const { patch } = toolCallDiff(item, workspaceRoot, m);
  const fileName = item.changes?.[0]?.path ?? item.fileName;
  const lines = patch ? stepDiffLines(patch, fileName) : null;
  if (!lines) return null;
  const limit = showsAll ? lines.length : DIFF_LINES[detail];
  const shown = lines.length > limit ? lines.slice(0, limit) : lines;
  const toggle = () => {
    setShowsAll(!showsAll);
    syncLayout();
  };
  return (
    <div className={stepBodyClassName} data-thread-find-ignore="">
      <StepDiff
        lines={shown}
        fileName={fileName}
        // An edit recorded only as old and new text doesn't say where in the file it was.
        numbered={item.diffStr !== undefined || item.oldStr === undefined}
      />
      {shown.length < lines.length ? (
        <ShowMoreLines count={lines.length - shown.length} onShow={toggle} />
      ) : showsAll ? (
        <MoreButton expanded onToggle={toggle}>{gt`Show less`}</MoreButton>
      ) : null}
    </div>
  );
}

function ReadStepPreview({ entry }: { entry: TimelineWorkEntry }) {
  const item = useStepItem(entry);
  const excerpt = item ? fileReadExcerpt(item) : null;
  return excerpt ? <FileReadStepPreview excerpt={excerpt} /> : null;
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
      return <CommandStepOutput entry={entry} detail={detail} onExpand={onExpand} />;
    case "file_change":
      return <FileStepDiff entry={entry} detail={detail} />;
    case "dynamic_tool":
      return toolGroupAction(entry) === "read" ? <ReadStepPreview entry={entry} /> : null;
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
    <span className="flex shrink-0 items-baseline gap-2 text-xs text-muted-foreground tabular-nums terminal-look:font-mono">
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
      {item.type === "command_execution" && item.exitCode !== undefined ? (
        <span className={cn("font-mono", item.exitCode !== 0 && "text-destructive-foreground")}>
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

/** A finished thought folds to its first sentence. */
export function StepThought({
  text,
  open,
  elapsedMs,
  children,
}: {
  text: string;
  open: boolean;
  elapsedMs: number | null;
  children: ReactNode;
}) {
  const gt = useGT();
  const m = useMessages();
  const syncLayout = useSyncLayout();
  const [expanded, setExpanded] = useState(false);
  if (open) return children;
  const summary =
    elapsedMs === null
      ? gt`Thought`
      : gt`Thought for ${{ duration: formatWholeSecondsDuration(elapsedMs, m) }}`;
  return (
    <>
      <MoreButton
        expanded={expanded}
        onToggle={() => {
          setExpanded(!expanded);
          syncLayout();
        }}
      >
        <span className="line-clamp-2 min-w-0 whitespace-normal wrap-anywhere text-start">
          {summary} · {liveThoughtLine(text.slice(0, 2048))}
        </span>
      </MoreButton>
      {expanded ? children : null}
    </>
  );
}

/** A step's line with what it acted on set in code, so verbs and targets read apart. */
export function StepLabel({
  label,
  target,
  input,
  command,
  showPrompt,
}: {
  label: string;
  command: boolean;
  showPrompt: boolean;
  target: string | null;
  input: string | null;
}) {
  const terminalLook = use(TerminalLookContext);
  const at = target ? label.indexOf(target) : -1;
  // The prompt mark beside a command already says that it ran.
  if (command && showPrompt && terminalLook && target) {
    return (
      <span className="text-foreground">
        <InlineShellCommand code={target} />
      </span>
    );
  }
  if (!target || at === -1) {
    return input === null ? (
      label
    ) : (
      <>
        {label} <span className="font-mono text-xs text-muted-foreground">{input}</span>
      </>
    );
  }
  return (
    <>
      {label.slice(0, at)}
      <span className="font-mono text-foreground">
        {command ? <InlineShellCommand code={target} /> : target}
      </span>
      {label.slice(at + target.length)}
    </>
  );
}
