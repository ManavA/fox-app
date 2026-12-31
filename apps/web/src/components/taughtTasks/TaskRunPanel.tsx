import type { SavedTask, TaskRun, TaughtTasksAnswerInput } from "@t3tools/contracts/taughtTasks";
import { part, plural, T, useGT } from "gt-react";
import { CircleCheckIcon, CircleXIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../ui/button";
import { DialogFooter, DialogHeader, DialogPanel, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Radio, RadioGroup } from "../ui/radio-group";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { Field, Problem } from "./taskParts";

/** What a run does now, and what it needs from the person. */
export function TaskRunPanel({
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
  readonly onAnswer: (answer: TaughtTasksAnswerInput["answer"]) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const { status, words, done, round, message, candidates = [] } = run;
  const [chosen, setChosen] = useState<string | null>(null);
  const title = {
    running: run.name,
    next: run.name,
    asks: gt`Continue?`,
    find: gt`Which one is it?`,
    done: gt`Done`,
    failed: gt`It stopped`,
    stopped: gt`Stopped`,
  }[status];
  const isOver = status === "done" || status === "failed" || status === "stopped";
  return (
    <>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
      </DialogHeader>
      <DialogPanel>
        <div className="flex flex-col gap-4">
          <div className="flex min-w-0 items-start gap-3">
            {status === "running" ? <Spinner className="mt-0.5 size-5 shrink-0" /> : null}
            {status === "done" ? (
              <CircleCheckIcon className="mt-0.5 size-5 shrink-0 text-success-foreground" />
            ) : null}
            {status === "failed" ? (
              <CircleXIcon className="mt-0.5 size-5 shrink-0 text-destructive-foreground" />
            ) : null}
            <div className="min-w-0 flex-1">
              <p role="status" className="text-sm wrap-anywhere">
                {status === "done"
                  ? gt`${plural({ count: done }, { one: "1 step", other: part`${{ count: done }} steps` })}`
                  : (words ?? gt`Starting`)}
              </p>
              {round === undefined || isOver ? null : (
                <p className="text-sm text-muted-foreground tabular-nums">
                  {gt`${{ at: round.at }} of ${{ of: round.of }}`}
                </p>
              )}
            </div>
          </div>
          {message === undefined || message === "" ? null : (
            <p
              className={
                status === "failed"
                  ? "text-sm wrap-anywhere text-destructive-foreground"
                  : "text-sm wrap-anywhere text-muted-foreground"
              }
            >
              {message}
            </p>
          )}
          {status === "find" ? (
            <RadioGroup aria-label={title} value={chosen} onValueChange={setChosen}>
              {candidates.map(({ id, name, role, near }) => (
                <div key={id} className="min-w-0 rounded-lg p-2 has-data-checked:bg-muted">
                  <Label>
                    <Radio value={id} />
                    <span className="min-w-0 wrap-anywhere">
                      {name || role}
                      {near === "" ? null : (
                        <span className="block text-sm font-normal text-muted-foreground">
                          {near}
                        </span>
                      )}
                    </span>
                  </Label>
                </div>
              ))}
            </RadioGroup>
          ) : null}
          <Problem>{problem}</Problem>
        </div>
      </DialogPanel>
      <DialogFooter>
        {isOver ? (
          <Button onClick={onClose}>
            <T>Close</T>
          </Button>
        ) : (
          <Button variant="outline" disabled={!canUse} onClick={() => onAnswer("stop")}>
            <T>Stop</T>
          </Button>
        )}
        {status === "next" || status === "asks" ? (
          <Button disabled={busy || !canUse} onClick={() => onAnswer("continue")}>
            {status === "next" ? gt`Do this step` : gt`Continue`}
          </Button>
        ) : null}
        {status === "find" ? (
          <Button
            disabled={busy || !canUse || !candidates.some(({ id }) => id === chosen)}
            onClick={() => chosen !== null && onAnswer({ use: chosen })}
          >
            <T>Use this</T>
          </Button>
        ) : null}
      </DialogFooter>
    </>
  );
}

/** Asks for the values of one run before it starts. */
export function TaskValues({
  saved,
  problem,
  busy,
  canUse,
  onRun,
}: {
  readonly saved: SavedTask;
  readonly problem: string | null;
  readonly busy: boolean;
  readonly canUse: boolean;
  readonly onRun: (values: ReadonlyArray<{ field: string; value: string }>) => void;
}) {
  const gt = useGT();
  const { fields } = saved.task;
  const [values, setValues] = useState<Readonly<Record<string, string>>>({});
  return (
    <form
      className="flex min-h-0 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        if (busy || !canUse) return;
        onRun(
          Object.entries(values)
            .filter(
              ([id, value]) => value !== "" || fields.find((f) => f.id === id)?.kind !== "date",
            )
            .map(([field, value]) => ({ field, value })),
        );
      }}
    >
      <DialogHeader>
        <DialogTitle>{saved.name}</DialogTitle>
      </DialogHeader>
      <DialogPanel>
        <div className="flex flex-col gap-4">
          {fields.map(({ id, name, kind, value }) => (
            <Field key={id} label={name}>
              {(input) => {
                const props = {
                  id: input,
                  value: values[id] ?? (kind === "date" ? "" : value),
                  onChange: ({ target }: { readonly target: { readonly value: string } }) =>
                    setValues({ ...values, [id]: target.value }),
                };
                if (kind === "list") return <Textarea rows={5} {...props} />;
                return (
                  <Input {...props} placeholder={kind === "date" ? gt`From today's date` : ""} />
                );
              }}
            </Field>
          ))}
          <Problem>{problem}</Problem>
        </div>
      </DialogPanel>
      <DialogFooter>
        <Button type="submit" disabled={busy || !canUse}>
          <T>Run</T>
        </Button>
      </DialogFooter>
    </form>
  );
}
