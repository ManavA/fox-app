import type { EnvironmentId, ScheduledTaskId } from "@t3tools/contracts/baseSchemas";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";

import { useCurrentProjectRef } from "../../hooks/useCurrentProjectRef";
import { AppPageWindow } from "../AppPageWindow";
import { ScheduledTasksSettings } from "./ScheduledTasksSettings";
import { SettingsScopeProvider } from "./SettingsScopeContext";
import type { SettingsScopeSearch } from "./settingsScope";

export function ScheduledTasksPage({
  environmentId,
  taskId,
  ...scope
}: SettingsScopeSearch & {
  readonly environmentId?: EnvironmentId | undefined;
  readonly taskId?: ScheduledTaskId | undefined;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const currentProject = useCurrentProjectRef();
  return (
    <SettingsScopeProvider
      search={scope}
      onChange={(next) => void navigate({ to: "/scheduled-tasks", search: next, replace: true })}
    >
      <AppPageWindow windowId="scheduled-tasks" title={gt`Scheduled tasks`}>
        <ScheduledTasksSettings
          environmentId={environmentId}
          taskId={taskId}
          currentProject={currentProject}
        />
      </AppPageWindow>
    </SettingsScopeProvider>
  );
}
