import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { PreviewAutomationUnavailableError } from "@t3tools/contracts/previewAutomation";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as PageChanges from "../../../pageChanges/PageChanges.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const Area = Schema.Struct({
  x: Schema.Number,
  y: Schema.Number,
  width: Schema.Number,
  height: Schema.Number,
  selector: Schema.optionalKey(Schema.String),
  text: Schema.optionalKey(Schema.String),
  gone: Schema.optionalKey(Schema.Literal(true)),
});

const PreviewCompareTool = Tool.make("preview_compare", {
  description:
    "Compare how pages of this project look now with how they looked before this turn, at phone and desktop width, light and dark. Call it before your first edit with the pages you will change: it takes the earlier pictures and answers `before_taken`. Call it after your edits to see what changed, then fix what you did not intend. `beforePath` and `afterPath` are PNG files you can open.",
  parameters: Schema.Struct({
    pages: Schema.optionalKey(
      Schema.Array(Schema.String.check(Schema.isMaxLength(2_048)))
        .check(Schema.isMaxLength(6))
        .annotate({
          description:
            "Paths such as '/prices', or full localhost addresses when no preview tab is open. Default: the open pages.",
        }),
    ),
  }),
  success: Schema.Struct({
    status: Schema.Literals(["before_taken", "compared"]),
    pages: Schema.optionalKey(Schema.Array(Schema.String)),
    unchangedViews: Schema.optionalKey(Schema.Number),
    views: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          page: Schema.String,
          width: Schema.Number,
          scheme: Schema.String,
          state: Schema.String,
          reason: Schema.optionalKey(Schema.String),
          areas: Schema.Array(Area),
          beforePath: Schema.optionalKey(Schema.String),
          afterPath: Schema.optionalKey(Schema.String),
        }),
      ),
    ),
  }),
  failure: Schema.Union([OrchestratorMcpFailure, PreviewAutomationUnavailableError]),
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    PageChanges.PageChanges,
  ],
})
  .annotate(Tool.Title, "Compare pages before and after")
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const PageChangesToolkit = Toolkit.make(PreviewCompareTool);
