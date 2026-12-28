import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

/** The checkout the tab's views ask fox about, and what the chat around the tab can do. */
export interface FoxWorkspace {
  readonly threadRef: ScopedThreadRef;
  readonly project: {
    readonly id: ProjectId;
    readonly workspaceRoot: string;
    readonly gitRoot: string | undefined;
  };
  /** Null for a new thread, which works in the project's folder until it starts. */
  readonly threadId: ThreadId | null;
  readonly worktreePath: string | null;
  readonly visible: boolean;
  /** Puts text into the composer without sending it. False while the composer takes no text. */
  readonly onInsertText: (text: string) => boolean;
  /** Runs a command in the thread's terminal. Resolves to the terminal, or null when it failed. */
  readonly onRunCommand: (name: string, command: string) => Promise<string | null>;
}

export function foxTarget(
  { threadRef, project, threadId }: Pick<FoxWorkspace, "threadRef" | "project" | "threadId">,
  fresh: boolean,
) {
  return {
    environmentId: threadRef.environmentId,
    input: {
      projectId: project.id,
      ...(threadId === null ? {} : { threadId }),
      ...(fresh ? { fresh: true } : {}),
    },
  };
}
