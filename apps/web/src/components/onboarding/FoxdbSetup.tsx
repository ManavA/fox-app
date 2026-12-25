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
import { Button } from "../ui/button";
import { Input } from "../ui/input";

const installCommand =
  "curl -fsSL https://raw.githubusercontent.com/ManavA/fox-db/main/scripts/install.sh | sh";

interface FoxdbSetupProps {
  readonly environmentId: EnvironmentId;
  readonly disabled: boolean;
  readonly indexing: boolean;
  readonly setIndexing: (indexing: boolean) => void;
  readonly onOpen: (project: ScopedProjectRef) => Promise<boolean>;
}

export function FoxdbSetup({
  environmentId,
  disabled,
  indexing,
  setIndexing,
  onOpen,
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
    await onOpen(ref);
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

  if (!status.fox || !status.foxd) {
    return (
      <div className="space-y-3">
        <p className="text-sm text-muted-foreground">
          <T>Run this command on the computer that hosts your project to install FoxDB.</T>
        </p>
        <pre className="overflow-x-auto rounded-md border bg-muted/40 p-3 text-xs">
          <code>{installCommand}</code>
        </pre>
        <Button size="sm" variant="outline" onClick={refresh} disabled={result.waiting}>
          <T>Check again</T>
        </Button>
      </div>
    );
  }

  return (
    <form className="space-y-3" onSubmit={openProject}>
      <p className="text-sm text-muted-foreground">
        <T>FoxDB is ready. Open a project folder on this computer to index its code.</T>
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={folderId} className="sr-only">
          <T>Project folder path</T>
        </label>
        <Input
          id={folderId}
          className="min-w-44 flex-1"
          placeholder={gt`Project folder path`}
          value={folder}
          onChange={(event) => setFolder(event.target.value)}
          disabled={disabled || indexing}
        />
        <Button type="submit" size="sm" disabled={disabled || indexing || folder.trim() === ""}>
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
