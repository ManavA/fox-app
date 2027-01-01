import { useGT } from "gt-react";
import { ListChecksIcon } from "lucide-react";

import { usePrimaryEnvironmentId } from "../../state/environments";
import { openTaughtTask } from "../../state/taughtTasks";
import { type CommandPaletteActionItem, ITEM_ICON_CLASS } from "../CommandPalette.logic";
import { useTeachTask } from "./useTeachTask";

/** Teach a task, and run each saved one. */
export function useTaughtTaskItems(): ReadonlyArray<CommandPaletteActionItem> {
  const gt = useGT();
  const environmentId = usePrimaryEnvironmentId();
  const { teach, tasks } = useTeachTask(environmentId);
  if (environmentId === null) return [];
  const icon = <ListChecksIcon className={ITEM_ICON_CLASS} />;
  return [
    ...(teach === null
      ? []
      : [
          {
            kind: "action" as const,
            value: "action:teach-task",
            searchTerms: ["teach", "record", "show", "task", "steps", "macro", "repeat", "skill"],
            title: gt`Teach a task`,
            icon,
            run: teach,
          },
        ]),
    ...tasks.map((task) => ({
      kind: "action" as const,
      value: `action:run-task:${task.projectId ?? "all"}:${task.name}`,
      searchTerms: ["run", "task", task.name, task.description],
      title: gt`Run ${{ name: task.name }}`,
      icon,
      run: async () => openTaughtTask({ environmentId, open: "run", task }),
    })),
  ];
}
