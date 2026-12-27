import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";

import { resolveProjectDefaultProviderModelSelection } from "../providerInstances";
import { readProject } from "../state/entities";
import { readEnvironment, readEnvironmentProviders } from "../state/environments";

/** The agent and model a new thread of the project starts with; null while no agent is ready. */
export function newThreadModelSelection(projectRef: ScopedProjectRef): ModelSelection | null {
  const settings = readEnvironment(projectRef.environmentId)?.serverConfig?.settings;
  if (settings === undefined) return null;
  const project = readProject(projectRef) ?? undefined;
  return (
    resolveProjectSettings(settings, projectRef.projectId, project).settings
      .defaultModelSelection ??
    resolveProjectDefaultProviderModelSelection(
      readEnvironmentProviders(projectRef.environmentId) ?? [],
      settings,
      projectRef.projectId,
    )
  );
}
