import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import { Link } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { CheckIcon } from "lucide-react";
import { useEffect } from "react";

import { isElectron } from "../../../env";
import { cn } from "../../../lib/utils";
import { computerControlEnvironment } from "../../../state/computerControl";
import { useEnvironmentQuery } from "../../../state/query";
import { useEnvironmentScope } from "../../../state/session";
import { Button } from "../../ui/button";
import { computerPermissionCopy } from "../computerPermissionCopy";
import type { ComputerSetupStep } from "../computerSetup.logic";
import { SetupCard } from "./SetupCard";

/** What the Mac allows Fox now. Null data until the server answers. */
export function useSetupComputer(environmentId: EnvironmentId, isPrimary: boolean) {
  const canChange = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const possible = isElectron && isPrimary && canChange;
  const query = useEnvironmentQuery(
    possible ? computerControlEnvironment.status({ environmentId, input: {} }) : null,
  );
  const status = query.data;
  return {
    status,
    refresh: query.refresh,
    offered: status?.availability === "ready" && status.platform === "darwin",
    checking: possible && query.isPending && status === null,
    isReady:
      status !== null && status.approved && status.permissions.every(({ granted }) => granted),
  };
}
export type SetupComputer = ReturnType<typeof useSetupComputer>;

/** Each permission with its state now. Set up opens the guide for that one and comes back here. */
export function ComputerStep({
  environmentId,
  computer: { status, refresh },
}: {
  readonly environmentId: EnvironmentId;
  readonly computer: SetupComputer;
}) {
  const gt = useGT();
  const m = useMessages();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window focus listener: the person comes back from System Settings with a new answer
  useEffect(() => {
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [refresh]);
  if (status === null) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        <T>Checking permissions…</T>
      </p>
    );
  }
  const rows: ReadonlyArray<{
    readonly step: ComputerSetupStep;
    readonly title: string;
    readonly purpose: string;
    readonly granted: boolean;
  }> = [
    {
      step: "approve",
      title: gt`Computer control`,
      purpose: gt`Agents in threads with Full access can use your apps. You can stop them at any time.`,
      granted: status.approved,
    },
    ...status.permissions.map(({ id, granted }) => {
      const copy = computerPermissionCopy(status.platform, id, status.systemVersion);
      return { step: id, title: m(copy.title), purpose: m(copy.purpose), granted };
    }),
  ];
  return (
    <SetupCard>
      <ul className="divide-y divide-border/60">
        {rows.map(({ step, title, purpose, granted }) => (
          <li key={step} className="flex items-center gap-3 py-3">
            <span
              className={cn(
                "flex size-6 shrink-0 items-center justify-center rounded-full transition-colors duration-300",
                granted ? "bg-success text-white" : "border-2 border-border",
              )}
            >
              {granted ? <CheckIcon className="size-3.5" strokeWidth={3} /> : null}
            </span>
            <div className="min-w-0 flex-1">
              <h2 className="text-sm font-medium">{title}</h2>
              <p className="text-xs text-muted-foreground">{purpose}</p>
            </div>
            {granted ? (
              <span className="text-xs font-medium text-success-foreground">
                <T>Allowed</T>
              </span>
            ) : (
              <Button
                size="xs"
                variant="outline"
                aria-label={gt`Set up ${{ name: title }}`}
                render={
                  <Link
                    to="/setup/computer"
                    search={{ machine: environmentId, from: "welcome", step }}
                  />
                }
              >
                <T>Set up</T>
              </Button>
            )}
          </li>
        ))}
      </ul>
    </SetupCard>
  );
}
