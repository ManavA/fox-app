import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { T, useGT, useMessages } from "gt-react";
import { type ReactNode, useId, useRef, useState } from "react";
import { isEnvironmentRpcUnavailable } from "@t3tools/client-runtime/state/runtime";
import type { NewProjectPublishTarget } from "@t3tools/client-runtime/operations/projects";

import { useNewProject } from "../../hooks/useNewProject";
import { useEnvironments, usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentScopeDenied } from "../../state/session";
import { FolderChooser } from "../onboarding/steps/FolderChooser";
import { Button, InlineButton } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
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
  supportsProjectFolders,
  useNewProjectPlaces,
} from "./newProjectPlace";
import { finishNewProject, useNewProjectRequest } from "./newProjectStore";

/** The name of a new project, and the folder it is made in. */
export function NewProjectForm({
  preferredEnvironmentId,
  onlyEnvironment = false,
  draftRequest = false,
  initialName = "",
  initialParentPath,
  publishTo = null,
  options,
  onCreate,
  onMade,
  onCreated,
  onBack,
}: {
  readonly preferredEnvironmentId: EnvironmentId | null;
  readonly onlyEnvironment?: boolean;
  readonly draftRequest?: boolean;
  readonly initialName?: string;
  readonly initialParentPath?: string;
  readonly publishTo?: NewProjectPublishTarget | null;
  readonly options?: ReactNode;
  readonly onCreate?: () => { [Symbol.dispose](): void };
  readonly onMade?: () => void;
  readonly onCreated: (ref: ScopedProjectRef, project: EnvironmentProject) => Promise<void>;
  readonly onBack: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const placeId = useId();
  const [name, setName] = useState(() =>
    draftRequest ? (useNewProjectRequest.getState().request?.name ?? initialName) : initialName,
  );
  const [suggestedParent, setSuggestedParent] = useState(initialParentPath);
  const [initializeGit, setInitializeGit] = useState(true);
  const pending = useRef(false);
  const [problem, setProblem] = useState<ReturnType<typeof newProjectProblem> | null>(null);
  const [folderMissing, setFolderMissing] = useState(false);
  const [creating, setCreating] = useState(false);
  const [placeOpen, setPlaceOpen] = useState(false);
  const [pickedEnvironmentId, setPickedEnvironmentId] = useState<EnvironmentId | null>(null);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const knownComputers = useEnvironments().environments;
  const computers = knownComputers.filter(
    (candidate) =>
      canMakeProjects(candidate) &&
      (!onlyEnvironment || candidate.environmentId === preferredEnvironmentId),
  );
  const { places, choosePlace } = useNewProjectPlaces();
  const createNewProject = useNewProject();
  const selectedId = pickedEnvironmentId ?? preferredEnvironmentId;
  const computer =
    selectedId !== null
      ? computers.find(({ environmentId }) => environmentId === selectedId)
      : (computers.find(({ environmentId }) => environmentId === primaryEnvironmentId) ??
        computers[0]);
  const offlineComputer = knownComputers.find(
    ({ environmentId, connection }) =>
      environmentId === selectedId && connection.phase !== "connected",
  );
  const config = computer?.serverConfig;
  const parentPath = computer
    ? chosenPlace(config, suggestedParent ?? places[computer.environmentId])
    : null;
  const place = placeLabel(parentPath ?? config?.newProjectsRoot ?? "", config?.homeDirectory);
  const modern = supportsProjectFolders(config);
  const exact = config?.environment.capabilities.newProjectPlace === true;
  const canChoosePlace = modern || exact;
  const denied = useEnvironmentScopeDenied(
    computer?.environmentId ?? null,
    AuthOrchestrationOperateScope,
  );

  const back = () => {
    if (draftRequest) finishNewProject();
    onBack();
  };
  const create = async () => {
    const trimmed = name.trim();
    if (pending.current || folderMissing || denied || computer === undefined || trimmed === "")
      return;
    const bad = badNameProblem(trimmed, modern);
    if (bad !== null) {
      setProblem({ text: m(bad), invalidName: true });
      return;
    }
    setProblem(null);
    pending.current = true;
    setCreating(true);
    using _operation = onCreate?.();
    const { request } = useNewProjectRequest.getState();
    // Another chat can ask for a name meanwhile; its form stays.
    const finish = () => {
      if (draftRequest && useNewProjectRequest.getState().request === request) finishNewProject();
    };
    try {
      const made = await createNewProject(
        {
          environmentId: computer.environmentId,
          name: trimmed,
          publishTo,
          ...(modern
            ? { initializeGit: initializeGit || publishTo !== null }
            : exact
              ? { exactName: true }
              : {}),
          ...(parentPath === null ? {} : { parentPath }),
        },
        async (ref, project) => {
          finish();
          await onCreated(ref, project);
        },
        (error) =>
          setProblem(
            isEnvironmentRpcUnavailable(error)
              ? { text: gt`${{ computer: computer.label }} is offline.`, invalidName: false }
              : newProjectProblem(
                  error,
                  m,
                  parentPath ?? config?.newProjectsRoot ?? place,
                  computer.label,
                ),
          ),
      );
      if (made) {
        if (parentPath !== null) choosePlace(computer.environmentId, parentPath);
        finish();
        onMade?.();
      }
    } finally {
      pending.current = false;
      setCreating(false);
    }
  };

  return (
    <form
      data-new-project-form={draftRequest || undefined}
      className="pointer-events-auto mx-auto w-full max-w-md space-y-2 px-4 text-start sm:px-0"
      onSubmit={(event) => {
        event.preventDefault();
        event.stopPropagation();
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
          data-broadcast-mask
          aria-label={gt`Project name`}
          aria-invalid={problem?.invalidName || undefined}
          aria-describedby={placeId}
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
          disabled={
            creating || folderMissing || denied || computer === undefined || name.trim() === ""
          }
        >
          {creating ? <T>Creating…</T> : <T>Create</T>}
        </Button>
      </div>
      {denied && computer ? (
        <p
          role="alert"
          data-broadcast-private
          className="wrap-anywhere text-destructive-foreground text-sm"
        >
          {gt`Fox cannot create folders in ${{ folder: parentPath ?? config?.newProjectsRoot ?? place }} on ${{ computer: computer.label }}.`}
        </p>
      ) : null}
      {problem === null && !folderMissing ? null : (
        <p
          role="alert"
          data-broadcast-private
          className="wrap-anywhere text-destructive-foreground text-sm"
        >
          {folderMissing ? m(missingFolderProblem) : problem?.text}
        </p>
      )}
      <div className="flex min-w-0 items-center gap-2 text-muted-foreground text-sm">
        <span id={placeId} data-broadcast-private className="min-w-0 truncate">
          {computer === undefined
            ? offlineComputer
              ? gt`${{ computer: offlineComputer.label }} is offline.`
              : gt`No computer is connected.`
            : computers.length > 1 || onlyEnvironment
              ? gt`in ${{ folder: place }} on ${{ computer: computer.label }}`
              : gt`in ${{ folder: place }}`}
        </span>
        {canChoosePlace ||
        computers.length > 1 ||
        (computer === undefined && computers.length > 0) ? (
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
              <div className="space-y-3" data-broadcast-private>
                {computers.length > 1 || (computer === undefined && computers.length > 0) ? (
                  <ToggleGroup
                    aria-label={gt`Computer`}
                    className="max-w-full flex-wrap"
                    value={computer ? [computer.environmentId] : []}
                    onValueChange={([value]) => {
                      const next = computers.find(({ environmentId }) => environmentId === value);
                      if (!next || next.environmentId === computer?.environmentId) return;
                      setPickedEnvironmentId(next.environmentId);
                      setSuggestedParent(undefined);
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
                {canChoosePlace && computer ? (
                  <FolderChooser
                    key={computer.environmentId}
                    environmentId={computer.environmentId}
                    initialPath={`${place.replace(/[\\/]+$/, "")}/`}
                    recent={[]}
                    disabled={false}
                    anyFolder
                    onChange={(folder) => {
                      if (folder) setSuggestedParent(folder.path);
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
      {modern ? (
        <label className="flex w-fit items-center gap-2 text-sm">
          <Checkbox
            checked={initializeGit || publishTo !== null}
            disabled={creating || publishTo !== null}
            onCheckedChange={setInitializeGit}
          />
          <T>Set up Git</T>
        </label>
      ) : null}
      {options}
    </form>
  );
}
