import type { ThreadStructureVisibleTurnItem } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { asRecord, shortLine } from "@t3tools/shared/stepSubjects";
import { resolveT3McpToolId } from "@t3tools/shared/t3McpToolPresentation";
import {
  useQuietThreadShellSelector,
  useQuietThreadVisibleTurnItemsValue,
} from "../../state/entities";

type Rows = ReadonlyArray<ThreadStructureVisibleTurnItem>;

interface AwaitedAgent {
  readonly threadId: string | null;
  readonly title: string | null;
}

/** The one chat that running tools wait for. Null for none, or for several. */
export function selectAwaitedAgent(rows: Rows): AwaitedAgent | null {
  const awaited = rows.flatMap(({ item }): AwaitedAgent[] => {
    if (item.type !== "dynamic_tool" || (item.status !== "running" && item.status !== "waiting"))
      return [];
    const input = asRecord(item.input);
    const tool = resolveT3McpToolId(item.toolName);
    if (tool === "t3_thread_wait")
      return [
        { threadId: typeof input?.threadId === "string" ? input.threadId : null, title: null },
      ];
    return tool === "delegate_task" && input?.mode === "wait"
      ? [{ threadId: null, title: shortLine(input.title) ?? null }]
      : [];
  });
  return awaited.length === 1 ? awaited[0]! : null;
}

const selectTitle = (shell: EnvironmentThreadShell | null) => shortLine(shell?.title) ?? null;

export function useAwaitedAgentTitle(ref: ScopedThreadRef | null): string | null {
  const awaited = useQuietThreadVisibleTurnItemsValue(ref, selectAwaitedAgent);
  const title = useQuietThreadShellSelector(
    ref === null || !awaited?.threadId
      ? null
      : { environmentId: ref.environmentId, threadId: ThreadId.make(awaited.threadId) },
    selectTitle,
  );
  return awaited?.title ?? title;
}
