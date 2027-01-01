import type { SavedTask, TaskField, TaughtTask } from "@t3tools/contracts/taughtTasks";
import { T, useGT } from "gt-react";
import { Undo2Icon, XIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../ui/button";
import { DialogFooter, DialogHeader, DialogPanel, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import {
  changeField,
  countSteps,
  isLoopField,
  proposeTitle,
  removeField,
  skillName,
} from "./taskEdits";
import { Field, Problem } from "./taskParts";
import { TaskSteps } from "./TaskSteps";

export interface TaskEdit {
  readonly title: string;
  readonly description: string | null;
  readonly task: TaughtTask;
  readonly past: ReadonlyArray<TaughtTask>;
}

export const editOf = (task: TaughtTask, saved: SavedTask | null): TaskEdit => ({
  title: saved?.name ?? proposeTitle(task),
  description: saved?.description ?? null,
  task,
  past: [],
});

export function TaskEditor({
  edit,
  isNew,
  problem,
  busy,
  canUse,
  onEdit,
  onDiscard,
  onTry,
  onSave,
}: {
  readonly edit: TaskEdit;
  readonly isNew: boolean;
  readonly problem: string | null;
  readonly busy: boolean;
  readonly canUse: boolean;
  readonly onEdit: (edit: TaskEdit) => void;
  readonly onDiscard: () => void;
  readonly onTry: () => void;
  readonly onSave: (named: { readonly name: string; readonly description: string }) => void;
}) {
  const gt = useGT();
  const { task, title, past } = edit;
  const [unnamed, setUnnamed] = useState(false);
  const name = isNew ? skillName(title) : title;
  const description = edit.description ?? title.trim();
  const steps = countSteps(task);
  const change = (next: TaughtTask) => onEdit({ ...edit, task: next, past: [...past, task] });
  const { skipped } = task;
  return (
    <form
      className="flex min-h-0 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        if (name === "") return setUnnamed(true);
        if (!busy && steps > 0 && description.trim() !== "")
          onSave({ name, description: description.trim() });
      }}
    >
      <DialogHeader>
        <DialogTitle>{isNew ? gt`New task` : title}</DialogTitle>
      </DialogHeader>
      <DialogPanel>
        <div className="flex flex-col gap-6">
          <div className="flex flex-col gap-4">
            {isNew ? (
              <Field label={gt`Name`}>
                {(id) => (
                  <Input
                    id={id}
                    value={title}
                    maxLength={64}
                    autoFocus
                    onFocus={({ target }) => {
                      if (title === proposeTitle(task)) target.select();
                    }}
                    aria-invalid={unnamed && name === ""}
                    onChange={({ target }) => onEdit({ ...edit, title: target.value })}
                  />
                )}
              </Field>
            ) : null}
            <Field label={gt`When to use it`}>
              {(id) => (
                <Input
                  id={id}
                  value={edit.description ?? title}
                  maxLength={1_024}
                  onChange={({ target }) => onEdit({ ...edit, description: target.value })}
                />
              )}
            </Field>
          </div>
          {task.fields.length === 0 ? null : (
            <section className="flex flex-col gap-2">
              <h3 className="text-sm font-medium">
                <T>Changes each time</T>
              </h3>
              <ul className="flex flex-col gap-2">
                {task.fields.map((field) => (
                  <FieldRow key={field.id} field={field} task={task} onChange={change} />
                ))}
              </ul>
            </section>
          )}
          <section className="flex flex-col gap-2">
            <div className="flex min-h-8 items-center justify-between gap-2">
              <h3 className="text-sm font-medium">
                <T>Steps</T>
              </h3>
              {past.length === 0 ? null : (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    onEdit({ ...edit, task: past.at(-1) ?? task, past: past.slice(0, -1) })
                  }
                >
                  <Undo2Icon />
                  <T>Undo</T>
                </Button>
              )}
            </div>
            {steps === 0 ? (
              <p className="text-sm text-muted-foreground">
                <T>No steps</T>
              </p>
            ) : (
              <TaskSteps task={task} onChange={change} />
            )}
            {skipped.length === 0 ? null : (
              <p className="text-sm text-muted-foreground">
                {gt`Not recorded: ${{ apps: skipped.join(", ") }}`}
              </p>
            )}
          </section>
          <Problem>{unnamed && name === "" ? gt`Give it a name.` : problem}</Problem>
        </div>
      </DialogPanel>
      <DialogFooter>
        {isNew ? (
          <Button className="sm:me-auto" variant="ghost" disabled={busy} onClick={onDiscard}>
            <T>Discard</T>
          </Button>
        ) : null}
        <Button variant="outline" disabled={busy || !canUse || steps === 0} onClick={onTry}>
          <T>Try it</T>
        </Button>
        <Button type="submit" disabled={busy || !canUse || steps === 0}>
          <T>Save</T>
        </Button>
      </DialogFooter>
    </form>
  );
}

function FieldRow({
  field,
  task,
  onChange,
}: {
  readonly field: TaskField;
  readonly task: TaughtTask;
  readonly onChange: (task: TaughtTask) => void;
}) {
  const gt = useGT();
  const { id, name, kind, value } = field;
  return (
    <li className="flex min-w-0 items-start gap-2">
      <div className="grid min-w-0 flex-1 gap-2 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <KeptInput
          label={gt`Name of the value`}
          value={name}
          onCommit={(next) => {
            const plain = next.replaceAll(/[[\]]/gu, "").trim();
            if (plain !== "") onChange(changeField(task, id, { name: plain }));
          }}
        />
        {kind === "date" ? (
          <p className="self-center text-sm wrap-anywhere text-muted-foreground">
            {gt`Date of the day it runs, such as ${{ value }}`}
          </p>
        ) : (
          <KeptInput
            label={gt`Value of ${{ name }}`}
            value={value}
            isLong={kind === "list"}
            onCommit={(next) => onChange(changeField(task, id, { value: next }))}
          />
        )}
      </div>
      <Button
        size="icon"
        variant="ghost-muted"
        className={isLoopField(task, id) ? "invisible" : undefined}
        aria-label={gt`Always use the same ${{ name }}`}
        onClick={() => onChange(removeField(task, field))}
      >
        <XIcon />
      </Button>
    </li>
  );
}

/** One undo step for each value, not for each letter. */
function KeptInput({
  label,
  value,
  isLong = false,
  onCommit,
}: {
  readonly label: string;
  readonly value: string;
  readonly isLong?: boolean;
  readonly onCommit: (value: string) => void;
}) {
  const [typed, setTyped] = useState<string | null>(null);
  const props = {
    "aria-label": label,
    value: typed ?? value,
    onChange: ({ target }: { readonly target: { readonly value: string } }) =>
      setTyped(target.value),
    onBlur: () => {
      if (typed !== null && typed !== value) onCommit(typed);
      setTyped(null);
    },
  };
  return isLong ? <Textarea rows={3} {...props} /> : <Input {...props} />;
}
