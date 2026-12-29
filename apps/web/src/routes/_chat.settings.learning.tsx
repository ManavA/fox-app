import { createFileRoute } from "@tanstack/react-router";
import { useGT } from "gt-react";

import { SkillLearning } from "../components/settings/SkillLearning";
import {
  SettingsLoadingNotice,
  SettingsPageContainer,
} from "../components/settings/settingsLayout";
import { useSettingsScope } from "../components/settings/SettingsScopeContext";

function SettingsLearningRoute() {
  const { environment, scope, configPending } = useSettingsScope();
  const gt = useGT();
  return (
    <SettingsPageContainer>
      {environment ? (
        <SkillLearning environmentId={environment.environmentId} />
      ) : configPending ? (
        <SettingsLoadingNotice />
      ) : (
        <p className="text-sm text-muted-foreground">
          {scope.kind === "environment"
            ? gt`Reconnect ${{ label: scope.label }} to see what Fox learned there.`
            : gt`Connect an environment to see what Fox learned there.`}
        </p>
      )}
    </SettingsPageContainer>
  );
}

export const Route = createFileRoute("/_chat/settings/learning")({
  component: SettingsLearningRoute,
});
