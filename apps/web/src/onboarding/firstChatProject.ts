import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";

import { resolveDefaultProjectRef } from "../hooks/useHandleNewThread";

/** Where the first chat with a real agent starts. Null when the computer has only the sample project. */
export const resolveFirstChatProject = (input: {
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly projectOrder: readonly string[];
  readonly lastUsedProjectKey: string | null;
  readonly environmentId: EnvironmentId;
  readonly sampleProjectId: ProjectId | null;
}): ScopedProjectRef | null =>
  resolveDefaultProjectRef(
    input.projects.filter(
      ({ environmentId, id }) =>
        environmentId === input.environmentId && id !== input.sampleProjectId,
    ),
    input.projectOrder,
    input.lastUsedProjectKey,
  );
