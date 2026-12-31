import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProjectCreateNewError } from "@t3tools/contracts/project";
import * as Schema from "effect/Schema";
import { msg } from "gt-react";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import type { EnvironmentPresentation } from "../../state/environments";

const PLACES_KEY = "fox:new-project-places:v1";
const Places = Schema.Record(Schema.String, Schema.String);
const NO_PLACES: typeof Places.Type = {};

/** The folder last chosen for new projects, per computer. */
export function useNewProjectPlaces() {
  const [places, setPlaces] = useLocalStorage(PLACES_KEY, NO_PLACES, Places);
  return {
    places,
    choosePlace: (environmentId: EnvironmentId, path: string) =>
      setPlaces((current) => ({ ...current, [environmentId]: path })),
  };
}

/** Null uses the server's own folder. Older servers know only that one. */
export function chosenPlace(
  config: EnvironmentPresentation["serverConfig"] | null | undefined,
  remembered: string | undefined,
): string | null {
  if (config?.environment.capabilities.newProjectPlace !== true) return null;
  return remembered ?? (config.settings.addProjectBaseDirectory.trim() || null);
}

export function placeLabel(path: string, home: string | undefined): string {
  const trimmed = path.length > 1 ? path.replace(/[\\/]+$/, "") : path;
  if (!home || !trimmed.startsWith(home)) return trimmed;
  const rest = trimmed.slice(home.length);
  return rest === "" || /^[\\/]/.test(rest) ? `~${rest}` : trimmed;
}

export const canMakeProjects = (environment: EnvironmentPresentation) =>
  environment.connection.phase === "connected" && environment.serverConfig?.newProjectsRoot != null;

const PROBLEMS = {
  "name-taken": msg("A folder with this name is already here."),
  "bad-name": msg("Use a letter or a number in the name, and no slash."),
  "no-permission": msg("Fox may not write in this folder."),
  "no-parent": msg("This folder does not exist."),
  "no-git": msg("Git is not installed on this computer."),
  failed: msg("The project could not be made."),
} as const satisfies Record<ProjectCreateNewError["reason"], unknown>;

export const missingFolderProblem = PROBLEMS["no-parent"];

const isCreateError = Schema.is(ProjectCreateNewError);

export const newProjectProblem = (error: unknown) =>
  PROBLEMS[isCreateError(error) ? error.reason : "failed"];

export const badNameProblem = (name: string) =>
  /[\\/]/.test(name) || !/[\p{L}\p{N}]/u.test(name) ? PROBLEMS["bad-name"] : null;
