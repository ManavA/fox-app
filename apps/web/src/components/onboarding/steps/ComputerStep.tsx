import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { Link } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { computerControlEnvironment } from "../../../state/computerControl";
import { useEnvironmentQuery } from "../../../state/query";
import { useEnvironmentScope } from "../../../state/session";
import { Button } from "../../ui/button";
import { WelcomeSection } from "./WelcomeSection";

/** Leads to the guided permissions, which people do not find in Settings by themselves. */
export function ComputerSection({
  environmentId,
  disabled,
}: {
  readonly environmentId: EnvironmentId;
  readonly disabled: boolean;
}) {
  const gt = useGT();
  const status = useEnvironmentQuery(
    computerControlEnvironment.status({ environmentId, input: {} }),
  ).data;
  const canChange = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  if (status?.availability !== "ready" || !canChange) return null;
  const isReady = status.approved && status.permissions.every(({ granted }) => granted);
  return (
    <WelcomeSection title={status.platform === "darwin" ? gt`Your Mac` : gt`Computer`}>
      <div className="flex min-h-10 flex-wrap items-center justify-between gap-3">
        <span className="min-w-0 flex-1 basis-60 text-sm">
          {isReady
            ? gt`Agents can use your apps in threads with Full access.`
            : gt`Let agents see the screen and use your apps. Fox shows you each permission.`}
        </span>
        <Button
          size="sm"
          variant="outline"
          disabled={disabled}
          render={
            <Link to="/setup/computer" search={{ machine: environmentId, from: "welcome" }} />
          }
        >
          {isReady ? gt`Check again` : gt`Set up`}
        </Button>
      </div>
    </WelcomeSection>
  );
}
