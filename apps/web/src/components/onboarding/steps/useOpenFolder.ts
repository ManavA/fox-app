import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  findProjectByPath,
  inferProjectTitleFromPath,
  resolveProjectPathForDispatch,
} from "@t3tools/client-runtime/state/projects";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useGT, useMessages } from "gt-react";

import { newProjectId } from "../../../lib/utils";
import { readProjects, waitForProject } from "../../../state/entities";
import { projectEnvironment } from "../../../state/projects";
import { useAtomCommand } from "../../../state/use-atom-command";
import { toastManager } from "../../ui/toast";

/** Makes an existing folder a project, or finds the project it already is. Null when it failed. */
export function useOpenFolder(environmentId: EnvironmentId, platform: string) {
  const gt = useGT();
  const m = useMessages();
  const createProject = useAtomCommand(projectEnvironment.create, { reportFailure: false });
  return async (folder: string): Promise<ScopedProjectRef | null> => {
    const path = resolveProjectPathForDispatch(folder, null, platform);
    const existing = findProjectByPath(
      readProjects().filter(
        (project) => project.environmentId === environmentId && project.archivedAt == null,
      ),
      path,
    );
    if (existing) return scopeProjectRef(environmentId, existing.id);
    const projectId = newProjectId();
    const result = await createProject({
      environmentId,
      input: {
        projectId,
        title: inferProjectTitleFromPath(path),
        workspaceRoot: path,
        createWorkspaceRootIfMissing: false,
        defaultModelSelection: null,
      },
    });
    if (result._tag !== "Success") {
      if (!isAtomCommandInterrupted(result)) {
        toastManager.add({
          type: "error",
          title: gt`Could not open this folder`,
          description: thrownErrorMessage(squashAtomCommandFailure(result), m) ?? undefined,
        });
      }
      return null;
    }
    // The server returns the project it already had for this folder under its own id.
    const ref = scopeProjectRef(environmentId, result.value?.id ?? projectId);
    await waitForProject(ref).catch(() => undefined);
    return ref;
  };
}
