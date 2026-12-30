import { createFileRoute } from "@tanstack/react-router";

import { DecisionEngineSettingsPage } from "../components/settings/DecisionEngineSettings";

export const Route = createFileRoute("/_chat/settings/local-models")({
  component: () => <DecisionEngineSettingsPage page="models" />,
});
