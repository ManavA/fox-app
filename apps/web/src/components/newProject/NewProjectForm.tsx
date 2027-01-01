import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { useNewProject } from "../../hooks/useNewProject";
import { useEnvironments, usePrimaryEnvironmentId } from "../../state/environments";
import { FolderChooser } from "../onboarding/steps/FolderChooser";
import { Button, InlineButton } from "../ui/button";
import { Input } from "../ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { ToggleGroup, Toggle } from "../ui/toggle-group";
import {
  badNameProblem,
  canMakeProjects,
  chosenPlace,
  missingFolderProblem,
  newProjectProblem,
  placeLabel,
  useNewProjectPlaces,
} from "./newProjectPlace";
import { finishNewProject, useNewProjectRequest } from "./newProjectStore";

/** The name of a new project, and the folder it is made in. */
export function NewProjectForm({
  preferredEnvironmentId,
  onCreated,
  onBack,
}: {
  readonly preferredEnvironmentId: EnvironmentId | null;
  readonly onCreated: (ref: ScopedProjectRef, project: EnvironmentProject) => Promise<void>;
  readonly onBack: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [name, setName] = useState(() => useNewProjectRequest.getState().request?.name ?? "");
  const [problem, setProblem] = useState<string | null>(null);
  const [folderMissing, setFolderMissing] = useState(false);
  const [creating, setCreating] = useState(false);
  const [placeOpen, setPlaceOpen] = useState(false);
  const [pickedEnvironmentId, setPickedEnvironmentId] = useState<EnvironmentId | null>(null);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const computers = useEnvironments().environments.filter(canMakeProjects);
  const { places, choosePlace } = useNewProjectPlaces();
  const createNewProject = useNewProject();
  const computer =
    [pickedEnvironmentId, preferredEnvironmentId, primaryEnvironmentId]
      .map((id) => computers.find(({ environmentId }) => environmentId === id))
      .find((found) => found !== undefined) ?? computers[0];
  const config = computer?.serverConfig;
  const parentPath = computer ? chosenPlace(config, places[computer.environmentId]) : null;
  const place = placeLabel(parentPath ?? config?.newProjectsRoot ?? "", config?.homeDirectory);
  const exact = config?.environment.capabilities.newProjectPlace === true;

  const back = () => {
    finishNewProject();
    onBack();
  };
  const create = async () => {
    const trimmed = name.trim();
    if (creating || folderMissing || computer === undefined || trimmed === "") return;
    const bad = badNameProblem(trimmed);
    if (bad !== null) {
      setProblem(m(bad));
      return;
    }
    setProblem(null);
    setCreating(true);
    const { request } = useNewProjectRequest.getState();
    // Another chat can ask for a name meanwhile; its form stays.
    const finish = () => {
      if (useNewProjectRequest.getState().request === request) finishNewProject();
    };
    const made = await createNewProject(
      {
        environmentId: computer.environmentId,
        name: trimmed,
        publishTo: null,
        ...(exact ? { exactName: true } : {}),
        ...(parentPath === null ? {} : { parentPath }),
      },
      async (ref, project) => {
        finish();
        await onCreated(ref, project);
      },
      (error) => setProblem(m(newProjectProblem(error))),
    );
    if (made) finish();
    setCreating(false);
  };

  return (
    <form
      data-new-project-form
      className="pointer-events-auto mx-auto w-full max-w-md space-y-2 px-4 text-start sm:px-0"
      onSubmit={(event) => {
        event.preventDefault();
        void create();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented || placeOpen || creating) return;
        event.preventDefault();
        event.stopPropagation();
        back();
      }}
    >
      <div className="flex gap-2">
        <Input
          autoFocus
          aria-label={gt`Project name`}
          aria-invalid={problem !== null || undefined}
          aria-describedby="new-project-place"
          placeholder={gt`Project name`}
          value={name}
          maxLength={200}
          readOnly={creating}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => {
            setName(event.target.value);
            setProblem(null);
          }}
        />
        <Button
          type="submit"
          disabled={creating || folderMissing || computer === undefined || name.trim() === ""}
        >
          {creating ? <T>Creating…</T> : <T>Create</T>}
        </Button>
      </div>
      {problem === null && !folderMissing ? null : (
        <p role="alert" className="text-destructive-foreground text-sm">
          {folderMissing ? m(missingFolderProblem) : problem}
        </p>
      )}
      <div className="flex min-w-0 items-center gap-2 text-muted-foreground text-sm">
        <span id="new-project-place" className="min-w-0 truncate">
          {computer === undefined
            ? gt`No computer is connected.`
            : computers.length > 1
              ? gt`in ${{ folder: place }} on ${{ computer: computer.label }}`
              : gt`in ${{ folder: place }}`}
        </span>
        {computer !== undefined && (exact || computers.length > 1) ? (
          <Popover
            open={placeOpen}
            onOpenChange={(open) => {
              setPlaceOpen(open);
              // The field starts again at the folder in use.
              if (open) setFolderMissing(false);
            }}
          >
            <PopoverTrigger
              disabled={creating}
              render={<InlineButton tone="default" className="shrink-0" />}
            >
              <T>Change</T>
            </PopoverTrigger>
            <PopoverPopup width="lg" align="start" aria-label={gt`Folder for the new project`}>
              <div className="space-y-3">
                {computers.length > 1 ? (
                  <ToggleGroup
                    aria-label={gt`Computer`}
                    className="max-w-full flex-wrap"
                    value={[computer.environmentId]}
                    onValueChange={([value]) => {
                      const next = computers.find(({ environmentId }) => environmentId === value);
                      if (next) setPickedEnvironmentId(next.environmentId);
                      setFolderMissing(false);
                      setProblem(null);
                    }}
                  >
                    {computers.map(({ environmentId, label }) => (
                      <Toggle key={environmentId} value={environmentId}>
                        {label}
                      </Toggle>
                    ))}
                  </ToggleGroup>
                ) : null}
                {exact ? (
                  <FolderChooser
                    key={computer.environmentId}
                    environmentId={computer.environmentId}
                    initialPath={`${place.replace(/[\\/]+$/, "")}/`}
                    recent={[]}
                    disabled={false}
                    anyFolder
                    onChange={(folder) => {
                      if (folder) choosePlace(computer.environmentId, folder.path);
                      setFolderMissing(folder === null);
                      setProblem(null);
                    }}
                    onOpen={() => undefined}
                    onPickNative={null}
                    onClone={null}
                  />
                ) : null}
                <div className="flex justify-end">
                  <Button size="sm" onClick={() => setPlaceOpen(false)}>
                    <T>Done</T>
                  </Button>
                </div>
              </div>
            </PopoverPopup>
          </Popover>
        ) : null}
      </div>
    </form>
  );
}
