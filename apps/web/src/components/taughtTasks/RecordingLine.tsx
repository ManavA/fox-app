import type { TaughtTasksState } from "@t3tools/contracts/taughtTasks";
import { T, useGT } from "gt-react";

import { cn } from "~/lib/utils";
import { VOICE_LEVEL_PILL_SURFACE } from "../chat/VoiceInputPill";
import { Button } from "../ui/button";

/** The person works in other apps while Fox records, so Fox itself stays free. */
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
    <section
      aria-label={gt`Teach a task`}
      className="pointer-events-none fixed inset-x-0 top-[max(0.25rem,env(safe-area-inset-top))] z-40 flex justify-center px-2"
    >
      <div
        className={cn(
          VOICE_LEVEL_PILL_SURFACE,
          "pointer-events-auto flex max-w-full items-center gap-1 rounded-full p-0.5 ps-3 text-sm lg:max-w-lg [-webkit-app-region:no-drag]",
          "transition-[opacity,translate] duration-260 ease-out starting:-translate-y-1 starting:opacity-0 motion-reduce:transition-none",
        )}
      >
        <span
          aria-hidden
          className={cn(
            "size-2 shrink-0 rounded-full",
            paused ? "bg-muted-foreground" : "bg-destructive",
          )}
        />
        {problem === null ? (
          <p role="status" className="min-w-0 truncate px-1">
            <span>{paused ? gt`Recording is paused` : gt`Fox is recording`}</span>
            {last === null ? null : (
              <span className="ps-2 text-muted-foreground max-lg:hidden">{last}</span>
            )}
          </p>
        ) : (
          <p role="alert" className="min-w-0 truncate px-1 text-destructive-foreground">
            {problem}
          </p>
        )}
        <Button
          size="sm-pill"
          variant="ghost"
          disabled={disabled}
          className="shrink-0"
          onClick={() => onRecord(paused ? "resume" : "pause")}
        >
          {paused ? gt`Resume` : gt`Pause`}
        </Button>
        <Button
          size="sm-pill"
          disabled={disabled}
          className="shrink-0"
          onClick={() => onRecord("stop")}
        >
          <T>Stop</T>
        </Button>
      </div>
    </section>
  );
}
