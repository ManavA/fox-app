import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";

import * as PageChanges from "../../../pageChanges/PageChanges.ts";
import { requireThreadMcpCapability } from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { PageChangesToolkit } from "./tools.ts";

export const layer = McpToolAccess.toLayer(PageChangesToolkit, {
  preview_compare: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* requireThreadMcpCapability("preview");
      const service = yield* PageChanges.PageChanges;
      const result = yield* service
        .compareForAgent({ threadId: scope.thread.threadId, pages: input?.pages ?? [] })
        .pipe(
          Effect.mapError(
            (error) =>
              new OrchestratorMcpFailure({ code: "orchestration_error", message: error.reason }),
          ),
        );
      if ("status" in result) return result;
      const shown = result.views.filter((view) => view.state !== "same");
      return {
        status: "compared" as const,
        unchangedViews: result.views.length - shown.length,
        views: shown.map((view) => ({
          page: view.path,
          width: view.width,
          scheme: view.scheme,
          state: view.state,
          ...(view.reason === null ? {} : { reason: view.reason }),
          areas: view.areas.map(({ before, after, element }) => ({
            ...(after ?? before ?? { x: 0, y: 0, width: 0, height: 0 }),
            ...(after === null ? { gone: true as const } : {}),
            ...(element === null ? {} : { selector: element.selector }),
            ...(element === null || element.text === "" ? {} : { text: element.text }),
          })),
          ...(view.before === null
            ? {}
            : { beforePath: service.picturePath(view.before.attachmentId) }),
          ...(view.after === null
            ? {}
            : { afterPath: service.picturePath(view.after.attachmentId) }),
        })),
      };
    }),
  ),
});
