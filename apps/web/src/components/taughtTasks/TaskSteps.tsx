import {
  closestCenter,
  DndContext,
  type DragEndEvent,
  PointerSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { restrictToParentElement, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { TaskItem, TaskStep, TaughtTask } from "@t3tools/contracts/taughtTasks";
import { isRisky, loopWords, marksIn, stepWords } from "@t3tools/shared/taughtTaskWords";
import { T, useGT } from "gt-react";
import { ArrowDownIcon, ArrowUpIcon, GripVerticalIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";

import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Switch } from "../ui/switch";
import { addField, changeStep, moveItem, removeItem, shownText, writtenText } from "./taskEdits";
import { Field } from "./taskParts";

interface StepsProps {
  readonly task: TaughtTask;
  readonly onChange: (task: TaughtTask) => void;
}

/** The steps in order. One is open at a time, to change what it writes or whether it asks. */
export function TaskSteps({ task, onChange }: StepsProps) {
  const gt = useGT();
  const [open, setOpen] = useState<string | null>(null);
  return (
    <StepList
      label={gt`Steps`}
      items={task.items}
      task={task}
      open={open}
      onOpen={setOpen}
      onChange={onChange}
    />
  );
}

function StepList({
  label,
  items,
  ...props
}: StepsProps & {
  readonly label: string;
  readonly items: ReadonlyArray<TaskItem>;
  readonly open: string | null;
  readonly onOpen: (id: string | null) => void;
}) {
  const { task, onChange } = props;
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));
  const ids = items.map(({ id }) => id);
  const drop = ({ active, over }: DragEndEvent) => {
    if (over === null || active.id === over.id) return;
    const id = String(active.id);
    onChange(moveItem(task, id, ids.indexOf(String(over.id)) - ids.indexOf(id)));
  };
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      modifiers={[restrictToVerticalAxis, restrictToParentElement]}
      onDragEnd={drop}
    >
      <SortableContext items={ids} strategy={verticalListSortingStrategy}>
        <ol aria-label={label} className="flex min-w-0 flex-col">
          {items.map((item, index) => (
            <StepRow key={item.id} item={item} index={index} count={items.length} {...props} />
          ))}
        </ol>
      </SortableContext>
    </DndContext>
  );
}

function StepRow({
  item,
  index,
  count,
  ...props
}: Omit<Parameters<typeof StepList>[0], "items" | "label"> & {
  readonly item: TaskItem;
  readonly index: number;
  readonly count: number;
}) {
  const gt = useGT();
  const { task, onChange, open, onOpen } = props;
  const { listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } =
    useSortable({ id: item.id });
  const isOpen = open === item.id;
  const words =
    item.do === "each"
      ? loopWords(item, task)
      : stepWords(item, (text) => shownText(task, text), task.system);
  const asks = item.do !== "each" && (isRisky(item) || item.ask === true || item.do === "you");
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(
        "min-w-0 rounded-lg [content-visibility:auto] [contain-intrinsic-size:auto_40px]",
        isOpen && "bg-muted",
        isDragging && "relative z-10 bg-popover shadow-md",
      )}
    >
      <div className="group flex min-h-10 min-w-0 items-center gap-2 ps-2">
        <span
          ref={setActivatorNodeRef}
          {...listeners}
          aria-hidden
          className="relative flex w-6 shrink-0 cursor-grab touch-none justify-center text-xs text-muted-foreground tabular-nums active:cursor-grabbing"
        >
          <span className="sm:group-hover:invisible">{index + 1}</span>
          <GripVerticalIcon className="absolute inset-y-0 my-auto hidden size-4 sm:group-hover:block" />
        </span>
        {item.do === "each" ? (
          <span className="min-w-0 flex-1 py-2 text-sm font-medium wrap-anywhere">{words}</span>
        ) : (
          <button
            type="button"
            aria-expanded={isOpen}
            className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 rounded-md py-2 text-start text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            onClick={() => onOpen(isOpen ? null : item.id)}
          >
            <span className="min-w-0 wrap-anywhere">{words}</span>
            {asks ? (
              <span className="shrink-0 rounded-sm bg-warning/12 px-1 text-xs text-warning-foreground">
                <T>Asks first</T>
              </span>
            ) : null}
          </button>
        )}
        <span
          className={cn(
            "flex shrink-0 items-center",
            !isOpen && "sm:opacity-0 sm:group-focus-within:opacity-100 sm:group-hover:opacity-100",
          )}
        >
          <Button
            size="icon-xs"
            variant="ghost-muted"
            disabled={index === 0}
            aria-label={gt`Move up: ${{ words }}`}
            onClick={() => onChange(moveItem(task, item.id, -1))}
          >
            <ArrowUpIcon />
          </Button>
          <Button
            size="icon-xs"
            variant="ghost-muted"
            disabled={index === count - 1}
            aria-label={gt`Move down: ${{ words }}`}
            onClick={() => onChange(moveItem(task, item.id, 1))}
          >
            <ArrowDownIcon />
          </Button>
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={gt`Delete: ${{ words }}`}
            onClick={() => onChange(removeItem(task, item.id))}
          >
            <Trash2Icon />
          </Button>
        </span>
      </div>
      {item.do === "each" ? (
        <div className="ps-6">
          <StepList label={words} items={item.steps} {...props} />
        </div>
      ) : isOpen ? (
        <StepDetails step={item} task={task} onChange={onChange} />
      ) : null}
    </li>
  );
}

function StepDetails({ step, task, onChange }: StepsProps & { readonly step: TaskStep }) {
  const gt = useGT();
  const writes = (step.do === "set" || step.do === "type") && step.text !== undefined;
  const text = step.text ?? "";
  // Kept as typed, so that half a name in brackets is not lost on the way.
  const [typed, setTyped] = useState<string | null>(null);
  const isRiskyStep = isRisky(step);
  return (
    <div className="flex flex-col gap-3 ps-10 pe-3 pb-3">
      {writes ? (
        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-48 flex-1">
            <Field label={gt`Text`}>
              {(id) => (
                <Input
                  id={id}
                  value={typed ?? shownText(task, text)}
                  onChange={({ target }) => setTyped(target.value)}
                  onBlur={() => {
                    if (typed === null) return;
                    onChange(changeStep(task, step.id, { text: writtenText(task, text, typed) }));
                    setTyped(null);
                  }}
                />
              )}
            </Field>
          </div>
          {text !== "" && marksIn(text).length === 0 ? (
            <Button variant="outline" onClick={() => onChange(addField(task, step))}>
              <T>Changes each time</T>
            </Button>
          ) : null}
        </div>
      ) : null}
      {step.do === "you" ? null : (
        <Label className="w-fit">
          <Switch
            checked={isRiskyStep || step.ask === true}
            disabled={isRiskyStep}
            onCheckedChange={(ask) => onChange(changeStep(task, step.id, { ask }))}
          />
          <T>Ask me first</T>
        </Label>
      )}
    </div>
  );
}
