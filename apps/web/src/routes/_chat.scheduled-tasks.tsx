import { createFileRoute } from "@tanstack/react-router";

import { ScheduledTasksPage } from "../components/settings/ScheduledTasksPage";
import { validateScheduledTasksSearch } from "../components/settings/scheduledTasksSettings.logic";
import { validateSettingsScopeSearch } from "../components/settings/settingsScope";

function ScheduledTasksRoute() {
  return <ScheduledTasksPage {...Route.useSearch()} />;
}

export const Route = createFileRoute("/_chat/scheduled-tasks")({
  validateSearch: (raw: Record<string, unknown>) => ({
    ...validateSettingsScopeSearch(raw),
    ...validateScheduledTasksSearch(raw),
  }),
  component: ScheduledTasksRoute,
});
