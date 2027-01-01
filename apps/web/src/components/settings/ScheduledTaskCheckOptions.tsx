import {
  checkResultTitle,
  SCHEDULED_TASK_GATE_WHEN,
  SCHEDULED_TASK_GATE_WHEN_LABELS,
} from "@t3tools/client-runtime/scheduled-task-check";
import type {
  ScheduledTaskCheckResult,
  ScheduledTaskGateWhen,
} from "@t3tools/contracts/scheduledTask";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { Button } from "../ui/button";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

/** When the check lets the agent start, and a try of it that starts none. */
export function ScheduledTaskCheckOptions(props: {
  readonly when: ScheduledTaskGateWhen;
  readonly onWhenChange: (when: ScheduledTaskGateWhen) => void;
  /** null while the form cannot try it yet. A failed call resolves to null and reports itself. */
  readonly onTry: (() => Promise<ScheduledTaskCheckResult | null>) | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<ScheduledTaskCheckResult | null>(null);
  const tryCheck = async () => {
    if (props.onTry === null) return;
    setRunning(true);
    setResult(null);
    setResult(await props.onTry());
    setRunning(false);
  };
  const said = result === null ? "" : (result.detail ?? result.output);
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Label htmlFor="scheduled-task-gate-when">
          <T>Start the agent</T>
        </Label>
        <Select
          value={props.when}
          onValueChange={(value) => {
            if (value !== null) props.onWhenChange(value);
          }}
        >
          <SelectTrigger size="sm" id="scheduled-task-gate-when" className="w-auto">
            <SelectValue>{m(SCHEDULED_TASK_GATE_WHEN_LABELS[props.when])}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {SCHEDULED_TASK_GATE_WHEN.map((choice) => (
              <SelectItem key={choice} value={choice}>
                {m(SCHEDULED_TASK_GATE_WHEN_LABELS[choice])}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          className="ms-auto"
          disabled={props.onTry === null || running}
          onClick={() => void tryCheck()}
        >
          {running ? gt`Checking…` : gt`Try the check now`}
        </Button>
      </div>
      <div role="status">
        {result === null ? null : (
          <div className="space-y-1 rounded-md bg-muted px-3 py-2 text-sm">
            <p className={result.outcome === "failed" ? "text-destructive" : undefined}>
              {checkResultTitle(result, m)}
            </p>
            {said === "" ? null : (
              <pre
                dir="ltr"
                className="max-h-40 overflow-auto font-mono text-xs whitespace-pre-wrap text-muted-foreground"
              >
                {said}
              </pre>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
