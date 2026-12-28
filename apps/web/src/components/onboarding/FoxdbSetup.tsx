import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { inferProjectTitleFromPath } from "@t3tools/client-runtime/state/projects";
import { CommandId, type EnvironmentId, type ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT } from "gt-react";
import { useId, useRef, useState, type FormEvent } from "react";

import { newProjectId } from "../../lib/utils";
import { onboardingProjectKey } from "../../onboarding/projectImport.logic";
import { readProjects, waitForProject } from "../../state/entities";
import { foxdbStatus, projectEnvironment } from "../../state/projects";
import { useAtomCommand } from "../../state/use-atom-command";
import { FoxdbInstallHelp, FoxdbMissingFolder, FoxdbUpdateNotice } from "../fox/FoxdbInstallation";
import { Button } from "../ui/button";
import { Input } from "../ui/input";

interface FoxdbSetupProps {
  readonly environmentId: EnvironmentId;
  readonly disabled: boolean;
  readonly indexing: boolean;
  readonly setIndexing: (indexing: boolean) => void;
  readonly onIndexed: (project: ScopedProjectRef) => void;
}

export function FoxdbSetup({
  environmentId,
  disabled,
  indexing,
  setIndexing,
  onIndexed,
}: FoxdbSetupProps) {
  const gt = useGT();
  const folderId = useId();
  const statusAtom = foxdbStatus({ environmentId, input: {} });
  const result = useAtomValue(statusAtom);
  const refresh = useAtomRefresh(statusAtom);
  const status = AsyncResult.getOrElse(result, () => null);
  const createProject = useAtomCommand(projectEnvironment.create, { reportFailure: false });
  const indexProject = useAtomCommand(projectEnvironment.foxdbIndex, { reportFailure: false });
  const [folder, setFolder] = useState("");
  const [error, setError] = useState<string | null>(null);
  const openedProjects = useRef(new Map<string, ProjectId>());

  const openAndIndex = async (workspaceRoot: string) => {
    const key = onboardingProjectKey(environmentId, workspaceRoot);
    const existing = readProjects().find(
      (project) =>
        project.environmentId === environmentId && project.workspaceRoot === workspaceRoot,
    );
    let projectId = existing?.id ?? openedProjects.current.get(key);
    if (projectId === undefined) {
      const newId = newProjectId();
      const created = await createProject({
        environmentId,
        input: {
          projectId: newId,
          commandId: CommandId.make(`onboarding:foxdb:open:${newId}`),
          title: inferProjectTitleFromPath(workspaceRoot),
          workspaceRoot,
          createWorkspaceRootIfMissing: false,
          defaultModelSelection: null,
        },
      });
      if (created._tag !== "Success") {
        setError(gt`Could not open this folder. Check the path and try again.`);
        return;
      }
      projectId = newId;
      openedProjects.current.set(key, projectId);
    }
    const ref = scopeProjectRef(environmentId, projectId);
    await waitForProject(ref);
    const indexed = await indexProject({ environmentId, input: { projectId } });
    if (indexed._tag !== "Success") {
      setError(gt`Could not index this project. Check FoxDB on the project host and try again.`);
      return;
    }
    onIndexed(ref);
  };

  const openProject = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const workspaceRoot = folder.trim();
    if (workspaceRoot === "" || disabled || indexing) return;

    setError(null);
    setIndexing(true);
    void openAndIndex(workspaceRoot)
      .catch(() => setError(gt`Could not open this project. Try again.`))
      .finally(() => setIndexing(false));
  };

  if (status === null) {
    return result._tag === "Failure" ? (
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-sm text-muted-foreground">
          <T>Could not check for FoxDB on this computer.</T>
        </p>
        <Button size="sm" variant="outline" onClick={refresh}>
          <T>Check again</T>
        </Button>
      </div>
    ) : (
      <p role="status" className="text-sm text-muted-foreground">
        <T>Checking for FoxDB…</T>
      </p>
    );
  }

  const missing = status.selection?.missingFolder;
  if (missing !== undefined) return <FoxdbMissingFolder missing={missing} onCheck={refresh} />;

  const tooOld = status.version?.state === "too-old";
  if (!status.fox || !status.foxd || tooOld) {
    return (
      <div className="space-y-3 text-sm text-muted-foreground">
        <p>
          <T>
            FoxDB indexes your code, so agents find it faster and Check & search shows what a change
            breaks.
          </T>{" "}
          {tooOld
            ? gt`The copy on this computer is too old.`
            : gt`It is not installed on this computer yet.`}
        </p>
        <FoxdbInstallHelp environmentId={environmentId} />
        <Button size="sm" variant="outline" onClick={refresh} disabled={result.waiting}>
          <T>Check again</T>
        </Button>
      </div>
    );
  }

  return (
    <form className="space-y-3" onSubmit={openProject}>
      <FoxdbUpdateNotice environmentId={environmentId} />
      <p className="text-sm text-muted-foreground">
        <T>
          FoxDB indexes your code, so agents find it faster and Check & search shows what a change
          breaks. Open a project folder to index it now, or do it later in Check & search.
        </T>
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={folderId} className="sr-only">
          <T>Project folder path</T>
        </label>
        <Input
          id={folderId}
          className="min-w-44 flex-1"
          placeholder={gt`Folder path, such as ${{ example: "~/code/my-app" }}`}
          value={folder}
          onChange={(event) => setFolder(event.target.value)}
          disabled={disabled || indexing}
        />
        <Button
          type="submit"
          size="sm"
          variant="outline"
          disabled={disabled || indexing || folder.trim() === ""}
        >
          {indexing ? <T>Indexing…</T> : <T>Open and index</T>}
        </Button>
      </div>
      {error === null ? null : (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </form>
  );
}
