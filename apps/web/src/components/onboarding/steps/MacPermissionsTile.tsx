import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import { Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { CheckIcon, HandIcon } from "lucide-react";

import { isElectron } from "../../../env";
import { cn } from "../../../lib/utils";
import { computerControlEnvironment } from "../../../state/computerControl";
import { useEnvironmentQuery } from "../../../state/query";
import { useEnvironmentScope } from "../../../state/session";
import { Button } from "../../ui/button";
import { useMacPermissionCard } from "../useMacPermissions";

/** Whether setup offers permissions: only the desktop app on the Mac that agents use has them. */
export function useOffersMacPermissions(environmentId: EnvironmentId, isPrimary: boolean) {
  const canChange = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const { data } = useEnvironmentQuery(
    isElectron && isPrimary && canChange
      ? computerControlEnvironment.status({ environmentId, input: {} })
      : null,
  );
  return data?.availability === "ready" && data.platform === "darwin";
}

/** How many permissions this Mac has given Fox, and the button that opens the card for the rest. */
export function MacPermissionsTile({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const card = useMacPermissionCard(environmentId);
  const isReady = card?.isReady ?? false;
  return (
    <section
      aria-labelledby="setup-permissions"
      className="flex flex-col items-center gap-3 rounded-2xl border border-border/70 bg-card/50 p-5 text-center"
    >
      <span
        aria-hidden
        className={cn(
          "flex size-14 items-center justify-center rounded-2xl transition-colors duration-300",
          isReady ? "bg-success text-white" : "bg-primary/12 text-primary",
        )}
      >
        {isReady ? <CheckIcon className="size-7" /> : <HandIcon className="size-7" />}
      </span>
      <div className="space-y-1">
        <h2 id="setup-permissions" className="font-medium">
          <T>Permissions of this Mac</T>
        </h2>
        <p role="status" className="text-sm text-muted-foreground tabular-nums">
          {card?.label ?? gt`Agents can use your apps once you allow it.`}
        </p>
      </div>
      {card === null ? (
        <Button
          variant="outline"
          render={
            <Link to="/setup/computer" search={{ machine: environmentId, from: "welcome" }} />
          }
        >
          <T>Set up</T>
        </Button>
      ) : (
        <>
          <p className="text-xs text-pretty text-muted-foreground">{card.detail}</p>
          <Button
            variant={isReady ? "ghost-muted" : "default"}
            aria-label={gt`${{ action: card.action.label }}: ${{ name: gt`Permissions of this Mac` }}`}
            onClick={() => void card.action.run()}
          >
            {card.action.label}
          </Button>
        </>
      )}
    </section>
  );
}
