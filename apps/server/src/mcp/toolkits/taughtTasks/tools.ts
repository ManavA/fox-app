import { ComputerControlError } from "@t3tools/contracts/computerControl";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { TaskRun, TaskValue, TaughtTaskError } from "@t3tools/contracts/taughtTasks";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as TaughtTasks from "../../../taughtTasks/TaughtTasks.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const ComputerTaskTool = Tool.make("computer_task", {
  description:
    "Run a task that a person showed Fox once, as its skill says. Pass `task` to start, then `run` until it is done.",
  parameters: Schema.Struct({
    task: Schema.optional(Schema.String.annotate({ description: "Name of the skill." })),
    values: Schema.optional(Schema.Array(TaskValue)),
    run: Schema.optional(Schema.String.annotate({ description: "Id of a run to wait for." })),
    use: Schema.optional(
      Schema.String.annotate({ description: "After `find`: id of the right candidate." }),
    ),
  }),
  success: TaskRun,
  failure: Schema.Union([TaughtTaskError, ComputerControlError, OrchestratorMcpFailure]),
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    TaughtTasks.TaughtTasks,
  ],
})
  .annotate(Tool.Title, "Run a taught task")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWithoutComputerControl);

export const TaughtTaskToolkit = Toolkit.make(ComputerTaskTool);
