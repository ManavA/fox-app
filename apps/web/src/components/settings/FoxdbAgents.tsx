import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { FoxAddToAgentsResult } from "@t3tools/contracts/fox";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { useGT, useMessages } from "gt-react";
import { useState } from "react";

import { projectEnvironment } from "../../state/projects";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { FoxdbUpdateNotice } from "../fox/FoxdbInstallation";
import { Button } from "../ui/button";

export function FoxdbAgents({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const m = useMessages();
  const canManage = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const addToAgents = useAtomCommand(projectEnvironment.foxAddToAgents, { reportFailure: false });
  const [adding, setAdding] = useState(false);
  const [outcome, setOutcome] = useState<FoxAddToAgentsResult | { readonly error: string } | null>(
    null,
  );
  const add = async () => {
    setAdding(true);
    setOutcome(null);
    const result = await addToAgents({ environmentId, input: {} });
    setAdding(false);
    if (result._tag === "Success") setOutcome(result.value);
    else if (!isAtomCommandInterrupted(result)) {
      setOutcome({
        error: thrownErrorMessage(squashAtomCommandFailure(result), m) ?? gt`Could not add foxdb.`,
      });
    }
  };
  return (
    <div className="flex flex-col items-start gap-2 px-3 py-3 text-sm text-muted-foreground sm:px-4">
      <FoxdbUpdateNotice environmentId={environmentId} />
      {canManage ? (
        <Button size="sm" variant="outline" disabled={adding} onClick={() => void add()}>
          {gt`Add foxdb to every agent`}
        </Button>
      ) : (
        <p>{gt`This device may not change agents, so it cannot add foxdb to them.`}</p>
      )}
      {outcome === null ? null : "error" in outcome ? (
        <p role="alert" className="text-destructive-foreground">
          {outcome.error}
        </p>
      ) : (
        <p role="status">
          {outcome.added
            ? gt`Added. Agents get foxdb in their next session.`
            : outcome.enabled
              ? gt`Agents already have foxdb through the server ${{ name: outcome.name }}.`
              : gt`The server ${{ name: outcome.name }} already runs foxdb but is off. Turn it on in Settings → Tools.`}
        </p>
      )}
      <p>
        {gt`To add dsh, open Settings → Providers → Local ACP command. Enter the command ${{ command: "dsh" }} and the arguments ${{ args: "--profile acp" }}.`}
      </p>
    </div>
  );
}
