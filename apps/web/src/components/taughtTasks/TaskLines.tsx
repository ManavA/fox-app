import type { TaskRun, TaughtTasksState } from "@t3tools/contracts/taughtTasks";
import { part, plural, T, useGT } from "gt-react";
import { CircleCheckIcon } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";

import { cn } from "~/lib/utils";
import { VOICE_LEVEL_PILL_SURFACE } from "../chat/VoiceInputPill";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { WorkingMark } from "../ui/working-mark";

/** The person or Fox works in other apps meanwhile, so Fox itself stays free. */
function TopLine({
  label,
  mark,
  problem,
  text,
  detail,
  children,
}: {
  readonly label: string;
  readonly mark: ReactNode;
  readonly problem: string | null;
  readonly text: string;
  readonly detail: string | null;
  readonly children: ReactNode;
}) {
  return (
    <section
      aria-label={label}
      className="pointer-events-none fixed inset-x-0 top-[max(0.25rem,env(safe-area-inset-top))] z-[49] flex justify-center px-2"
    >
      <div
        className={cn(
          VOICE_LEVEL_PILL_SURFACE,
          "pointer-events-auto flex max-w-full items-center gap-1 rounded-full p-0.5 ps-3 text-sm lg:max-w-lg [-webkit-app-region:no-drag]",
          "transition-[opacity,translate] starting:-translate-y-1 starting:opacity-0 motion-reduce:transition-none",
        )}
      >
        {mark}
        {problem === null ? (
          <Tooltip>
            <TooltipTrigger
              render={<p role="status" className="min-w-0 truncate px-1" dir="auto" />}
            >
              <span>{text}</span>
              {detail === null ? null : (
                <span className="ps-2 text-muted-foreground max-lg:hidden">{detail}</span>
              )}
            </TooltipTrigger>
            <TooltipPopup className="wrap-anywhere">
              {[text, detail].filter(Boolean).join(" · ")}
            </TooltipPopup>
          </Tooltip>
        ) : (
          <p role="alert" className="min-w-0 truncate px-1 text-destructive-foreground">
            {problem}
          </p>
        )}
        {children}
      </div>
    </section>
  );
}

const LineButton = (props: ComponentProps<typeof Button>) => (
  <Button size="sm-pill" className="shrink-0" {...props} />
);

const Dot = ({ className }: { readonly className: string }) => (
  <span aria-hidden className={cn("size-2 shrink-0 rounded-full", className)} />
);

export function RecordingLine({
  recording,
  problem,
  disabled,
  onRecord,
}: {
  readonly recording: NonNullable<TaughtTasksState["recording"]>;
  readonly problem: string | null;
  readonly disabled: boolean;
  readonly onRecord: (action: "pause" | "resume" | "stop") => void;
}) {
  const gt = useGT();
  const { paused, last } = recording;
  return (
    <TopLine
      label={gt`Teach a task`}
      mark={<Dot className={paused ? "bg-muted-foreground" : "bg-destructive"} />}
      problem={problem}
      text={paused ? gt`Recording is paused` : gt`Fox is recording`}
      detail={last}
    >
      <LineButton
        variant="ghost"
        disabled={disabled}
        onClick={() => onRecord(paused ? "resume" : "pause")}
      >
        {paused ? gt`Resume` : gt`Pause`}
      </LineButton>
      <LineButton disabled={disabled} onClick={() => onRecord("stop")}>
        <T>Stop</T>
      </LineButton>
    </TopLine>
  );
}

/** A run that needs no decision. Questions and failures open a window instead. */
export function RunLine({
  run,
  problem,
  busy,
  canUse,
  onAnswer,
  onClose,
}: {
  readonly run: TaskRun;
  readonly problem: string | null;
  readonly busy: boolean;
  readonly canUse: boolean;
  readonly onAnswer: (answer: "stop" | "continue") => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const { status, name, words, done, round, message = "" } = run;
  const isOver = status === "done" || status === "stopped";
  return (
    <TopLine
      label={name}
      mark={
        status === "running" ? (
          <WorkingMark />
        ) : status === "done" ? (
          <CircleCheckIcon aria-hidden className="size-3.5 shrink-0 text-success-foreground" />
        ) : (
          <Dot className="bg-muted-foreground" />
        )
      }
      problem={problem}
      text={
        status === "done"
          ? gt`Finished`
          : status === "stopped"
            ? gt`Stopped`
            : (words ?? gt`Starting`)
      }
      detail={
        status === "done"
          ? gt`${plural({ count: done }, { one: "1 step", other: part`${{ count: done }} steps` })}`
          : isOver
            ? message || null
            : round === undefined
              ? null
              : gt`${{ at: round.at }} of ${{ of: round.of }}`
      }
    >
      {isOver ? (
        <LineButton onClick={onClose}>
          <T>Close</T>
        </LineButton>
      ) : (
        <LineButton variant="ghost" disabled={!canUse} onClick={() => onAnswer("stop")}>
          <T>Stop</T>
        </LineButton>
      )}
      {status === "next" ? (
        <LineButton disabled={busy || !canUse} onClick={() => onAnswer("continue")}>
          {gt`Do this step`}
        </LineButton>
      ) : null}
    </TopLine>
  );
}
