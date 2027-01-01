import {
  closestCenter,
  DndContext,
  type DragEndEvent,
  PointerSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { restrictToVerticalAxis } from "@dnd-kit/modifiers";
import { SortableContext, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { RunId } from "@t3tools/contracts/baseSchemas";
import { T, useGT } from "gt-react";
import { GripVerticalIcon } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";

import { useMotionSortable } from "../../hooks/useMotionSortable";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";

/** Why the queue waits, and what to do with all of it. */
export function QueueBar(props: {
  readonly heldReason: string | null;
  readonly canSendAll: boolean;
  readonly busy: boolean;
  readonly onResume: () => void;
  readonly onSendAll: () => void;
}) {
  if (props.heldReason === null && !props.canSendAll) return null;
  return (
    <div className="flex flex-wrap items-center justify-end gap-x-2 gap-y-1 pe-1 text-xs text-muted-foreground">
      {props.heldReason === null ? null : (
        <>
          <span role="status">{props.heldReason}</span>
          <Button size="xs" variant="ghost" disabled={props.busy} onClick={props.onResume}>
            <T>Resume</T>
          </Button>
        </>
      )}
      {props.canSendAll ? (
        <Button size="xs" variant="ghost" disabled={props.busy} onClick={props.onSendAll}>
          <T>Send all as one</T>
        </Button>
      ) : null}
    </div>
  );
}

/** The waiting messages a person can drag, or move with the arrow keys on the handle. */
export function QueueSorter(props: {
  readonly ids: ReadonlyArray<RunId>;
  readonly onMove: (runId: RunId, from: number, to: number) => void;
  readonly children: ReactNode;
}) {
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));
  const drop = ({ active, over }: DragEndEvent) => {
    const from = props.ids.indexOf(active.id as RunId);
    const to = over === null ? -1 : props.ids.indexOf(over.id as RunId);
    if (from >= 0 && to >= 0 && from !== to) props.onMove(props.ids[from]!, from, to);
  };
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      modifiers={[restrictToVerticalAxis]}
      onDragEnd={drop}
    >
      <SortableContext items={[...props.ids]} strategy={verticalListSortingStrategy}>
        {props.children}
      </SortableContext>
    </DndContext>
  );
}

export function QueueRow({
  id,
  movable,
  disabled,
  onStep,
  children,
  className,
  ...row
}: Omit<ComponentProps<"li">, "id" | "children"> & {
  readonly id: string;
  readonly movable: boolean;
  readonly disabled: boolean;
  /** One place up or down. */
  readonly onStep: (by: -1 | 1) => void;
  readonly children: (handle: ReactNode) => ReactNode;
}) {
  const gt = useGT();
  const { listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } =
    useMotionSortable({ id, disabled: !movable || disabled });
  return (
    <li
      {...row}
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(className, isDragging && "relative z-10 opacity-80")}
    >
      {children(
        movable ? (
          <Button
            {...listeners}
            ref={setActivatorNodeRef}
            size="icon-xs"
            variant="ghost-muted"
            className="cursor-grab touch-none active:cursor-grabbing"
            aria-label={gt`Drag to change the order`}
            // Busy for a moment after each step, and a disabled button would lose the focus.
            aria-disabled={disabled}
            onKeyDown={(event) => {
              if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
              event.preventDefault();
              if (!disabled) onStep(event.key === "ArrowUp" ? -1 : 1);
            }}
          >
            <GripVerticalIcon />
          </Button>
        ) : null,
      )}
    </li>
  );
}
