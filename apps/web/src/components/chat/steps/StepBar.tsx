import {
  PLAY_SPEEDS,
  type PlaySpeed,
  markPosition,
  playDelay,
} from "@t3tools/client-runtime/run-steps";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { RunStep, RunStepList } from "@t3tools/contracts/runSteps";
import { useGT } from "gt-react";
import {
  FileDiffIcon,
  GitBranchPlusIcon,
  PauseIcon,
  PlayIcon,
  SearchCodeIcon,
  XIcon,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

import { cn } from "~/lib/utils";
import { useRightPanelStore } from "../../../rightPanelStore";
import { orchestrationEnvironment } from "../../../state/orchestration";
import { useEnvironmentQuery } from "../../../state/query";
import { Button } from "../../ui/button";
import { SharedTooltipTrigger } from "../../ui/shared-tooltip";
import { Spinner } from "../../ui/spinner";
import { DiffStatLabel } from "../DiffStatLabel";
import { StepBranchDialog } from "./StepBranchDialog";
import { StepSearchDialog } from "./StepSearchDialog";
import { closeSteps, type OpenSteps, showStep } from "./stepsStore";

export default function StepBar({
  threadRef,
  open,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly open: OpenSteps;
}) {
  const gt = useGT();
  const { data, error, refresh } = useEnvironmentQuery(
    orchestrationEnvironment.runSteps.subscribe({
      environmentId: open.environmentId,
      input: open.target,
    }),
  );
  return (
    <section
      aria-label={gt`Steps`}
      data-step-bar
      className="mb-2 flex flex-col gap-1 rounded-lg bg-muted/60 px-2 py-1.5 text-xs"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.preventDefault();
        event.stopPropagation();
        closeSteps();
      }}
    >
      {data !== null && data.steps.length > 0 ? (
        <Steps threadRef={threadRef} open={open} list={data} />
      ) : (
        <div className="flex min-h-7 items-center gap-2">
          <p role="status" className="min-w-0 flex-1 truncate text-muted-foreground">
            {error !== null ? (
              error
            ) : data === null ? (
              <Spinner className="size-4" />
            ) : (
              gt`No steps in this turn`
            )}
          </p>
          {error === null ? null : (
            <Button size="xs" variant="ghost" onClick={refresh}>
              {gt`Try again`}
            </Button>
          )}
          <CloseButton />
        </div>
      )}
    </section>
  );
}

function CloseButton() {
  const gt = useGT();
  return (
    <Button size="icon-xs" variant="ghost" aria-label={gt`Close steps`} onClick={closeSteps}>
      <XIcon />
    </Button>
  );
}

function BarAction(props: {
  readonly label: string;
  readonly icon: ReactNode;
  readonly disabled?: boolean;
  readonly onClick: () => void;
}) {
  return (
    <SharedTooltipTrigger
      render={
        <Button
          size="xs"
          variant="ghost"
          aria-label={props.label}
          disabled={props.disabled}
          onClick={props.onClick}
        />
      }
      label={props.label}
    >
      {props.icon}
      <span className="hidden @2xl:inline">{props.label}</span>
    </SharedTooltipTrigger>
  );
}

function useStepNote() {
  const gt = useGT();
  return (step: RunStep) => {
    if (step.running) return gt`running`;
    if (step.permanent === "pushed") return gt`pushed, cannot be taken back`;
    if (step.permanent === "published") return gt`published, cannot be taken back`;
    if (step.permanent === "sent") return gt`sent, cannot be taken back`;
    if (step.files === "removed") return gt`files no longer kept`;
    if (step.unsavedReason === "too_large") return gt`files not saved: too large`;
    if (step.unsavedReason === "slow") return gt`files not saved: too slow here`;
    if (step.unsavedReason === "busy") return gt`files not saved: folder was in use`;
    if (step.unsavedReason === "no_repository") return gt`files not saved: no Git here`;
    if (step.files === "unsaved") return gt`files not saved`;
    return null;
  };
}

function Steps({
  threadRef,
  open,
  list,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly open: OpenSteps;
  readonly list: RunStepList;
}) {
  const gt = useGT();
  const noteOf = useStepNote();
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<PlaySpeed>(4);
  const [dialog, setDialog] = useState<"branch" | "search" | null>(null);
  const last = list.steps.length - 1;
  const found = list.steps.findIndex((step) => step.itemId === open.itemId);
  const index = found === -1 ? last : found;
  const step = list.steps[index]!;
  const next = list.steps[index + 1];
  const show = (to: number) => showStep(list.steps[to]?.itemId ?? null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a timer moves the bar on while it plays
  useEffect(() => {
    if (!playing || next === undefined) return;
    const timer = setTimeout(
      () => {
        showStep(next.itemId);
        if (index + 1 >= last) setPlaying(false);
      },
      playDelay(step, next, speed),
    );
    return () => clearTimeout(timer);
  }, [playing, next, step, speed, index, last]);

  const note = noteOf(step);
  const total = list.omitted + list.steps.length;
  const position = gt`Step ${{ number: step.number }} of ${{ total }}`;
  const status = step.failed
    ? step.exitCode === undefined
      ? gt`failed`
      : gt`failed, exit code ${{ code: step.exitCode }}`
    : null;
  const spoken = [position, step.label, status, note].filter(Boolean).join(", ");
  const hasFiles = list.startSaved || list.steps.some((entry) => entry.files === "saved");

  return (
    <div className="@container flex flex-col gap-1">
      <div className="flex min-w-0 items-center gap-1">
        <p className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 px-1 @lg:flex-nowrap">
          <span className="shrink-0 font-medium tabular-nums">{position}</span>
          <span className="order-last min-w-0 basis-full truncate font-mono @lg:order-none @lg:basis-auto">
            {step.label}
          </span>
          {status === null ? null : (
            <span className="shrink-0 text-destructive-foreground">{status}</span>
          )}
          {note === null ? null : (
            <span className="min-w-0 truncate text-muted-foreground">{note}</span>
          )}
        </p>
        <SharedTooltipTrigger
          render={
            <Button
              size="xs"
              variant="ghost"
              aria-label={gt`Changes at this step`}
              disabled={!hasFiles}
              onClick={() => {
                showStep(step.itemId);
                useRightPanelStore.getState().open(threadRef, "diff");
              }}
            />
          }
          label={gt`Changes at this step`}
        >
          {step.files === "saved" ? (
            <DiffStatLabel
              layout="inline"
              additions={step.additions ?? 0}
              deletions={step.deletions ?? 0}
            />
          ) : (
            <FileDiffIcon />
          )}
        </SharedTooltipTrigger>
        <BarAction
          label={gt`Start again from here`}
          icon={<GitBranchPlusIcon />}
          disabled={!hasFiles}
          onClick={() => {
            setPlaying(false);
            setDialog("branch");
          }}
        />
        <BarAction
          label={gt`Find the step that broke it`}
          icon={<SearchCodeIcon />}
          disabled={!hasFiles}
          onClick={() => {
            setPlaying(false);
            setDialog("search");
          }}
        />
        <CloseButton />
      </div>
      <div className="flex items-center gap-1">
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={playing ? gt`Pause` : gt`Play`}
          disabled={last === 0}
          onClick={() => {
            if (!playing && index === last) show(0);
            setPlaying(!playing);
          }}
        >
          {playing ? <PauseIcon /> : <PlayIcon />}
        </Button>
        <Button
          size="xs"
          variant="ghost"
          className="w-10"
          aria-label={gt`Speed: ${{ speed }} times`}
          onClick={() =>
            setSpeed(PLAY_SPEEDS[(PLAY_SPEEDS.indexOf(speed) + 1) % PLAY_SPEEDS.length]!)
          }
        >
          {speed}×
        </Button>
        <div className="relative flex h-7 min-w-0 flex-1 items-center">
          <input
            type="range"
            autoFocus
            min={0}
            max={last}
            step={1}
            value={index}
            aria-label={gt`Step`}
            aria-valuetext={spoken}
            className="relative z-10 h-7 w-full cursor-pointer accent-primary"
            onPointerDown={() => setPlaying(false)}
            onChange={(event) => {
              setPlaying(false);
              show(Number(event.currentTarget.value));
            }}
          />
          {list.steps.map((entry, at) =>
            entry.failed || entry.permanent !== undefined ? (
              <span
                key={entry.itemId}
                aria-hidden
                data-step-mark={entry.failed ? "failed" : "permanent"}
                className={cn(
                  "pointer-events-none absolute bottom-0 h-1.5 w-0.5 -translate-x-1/2",
                  entry.failed ? "bg-destructive" : "bg-warning",
                )}
                style={{ left: markPosition(at, last) }}
              />
            ) : null,
          )}
        </div>
      </div>
      {dialog === "branch" ? (
        <StepBranchDialog
          threadRef={threadRef}
          target={open.target}
          list={list}
          step={step}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog === "search" ? (
        <StepSearchDialog
          environmentId={open.environmentId}
          target={open.target}
          list={list}
          onShowStep={(number) => {
            const found = list.steps.find((entry) => entry.number === number);
            if (found) showStep(found.itemId);
            setDialog(null);
          }}
          onClose={() => setDialog(null)}
        />
      ) : null}
    </div>
  );
}
