import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { T } from "gt-react";
import { FolderPlusIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { useEnvironment } from "../../state/environments";
import { useEnvironmentScope } from "../../state/session";
import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPopup, DialogTitle, DialogTrigger } from "../ui/dialog";
import { NewProjectForm } from "./NewProjectForm";
import { canMakeProjects, supportsProjectFolders } from "./newProjectPlace";

export function NewProjectButton({
  environmentId,
  disabled,
  onCreated,
}: {
  readonly environmentId: EnvironmentId;
  readonly disabled?: boolean | undefined;
  readonly onCreated: (project: ScopedProjectRef) => void;
}) {
  const [open, setOpen] = useState(false);
  const environment = useEnvironment(environmentId);
  const canCreate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  if (
    !open &&
    (!environment ||
      !canMakeProjects(environment) ||
      !canCreate ||
      !supportsProjectFolders(environment.serverConfig))
  )
    return null;

  return (
    <NewProjectDialog
      environmentId={environmentId}
      open={open}
      onOpenChange={setOpen}
      onCreated={onCreated}
      trigger={
        <DialogTrigger
          render={<Button type="button" variant="outline" size="sm" disabled={disabled} />}
        >
          <FolderPlusIcon />
          <T>New folder</T>
        </DialogTrigger>
      }
    />
  );
}

export function NewProjectDialog({
  environmentId,
  initialParentPath,
  open,
  onOpenChange,
  onCreated,
  trigger,
}: {
  readonly environmentId: EnvironmentId;
  readonly initialParentPath?: string;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onCreated: (project: ScopedProjectRef) => void | Promise<void>;
  readonly trigger?: ReactNode;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {trigger}
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>
            <T>New folder</T>
          </DialogTitle>
        </DialogHeader>
        {open ? (
          <div className="px-4 pb-4">
            <NewProjectForm
              preferredEnvironmentId={environmentId}
              onlyEnvironment
              {...(initialParentPath === undefined ? {} : { initialParentPath })}
              onBack={() => onOpenChange(false)}
              onMade={() => onOpenChange(false)}
              onCreated={async (ref) => onCreated(ref)}
            />
          </div>
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}
