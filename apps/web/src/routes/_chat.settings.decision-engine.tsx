import { createFileRoute } from "@tanstack/react-router";

import { DecisionEngineSettingsPage } from "../components/settings/DecisionEngineSettings";

export const Route = createFileRoute("/_chat/settings/decision-engine")({
  component: () => <DecisionEngineSettingsPage page="engine" />,
});
