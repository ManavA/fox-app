import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { FoxAddToAgentsResult } from "@t3tools/contracts/fox";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { DSH_LABEL } from "@t3tools/shared/dsh";
import { useGT, useMessages } from "gt-react";
import { useState } from "react";

import { projectEnvironment } from "../../state/projects";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  FoxdbMissingFolder,
  FoxdbUpdateNotice,
  useMissingFoxdbFolder,
} from "../fox/FoxdbInstallation";
import { Button } from "../ui/button";
import { SettingsRow } from "./settingsLayout";

type AddOutcome = FoxAddToAgentsResult | { readonly error: string } | null;

/** Adds foxdb for every agent. Null when this device may not change agents. */
function useAddFoxdb(environmentId: EnvironmentId): (() => Promise<AddOutcome>) | null {
  const gt = useGT();
  const m = useMessages();
  const canManage = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const addToAgents = useAtomCommand(projectEnvironment.foxAddToAgents, { reportFailure: false });
  if (!canManage) return null;
  return async () => {
    const result = await addToAgents({ environmentId, input: {} });
    if (result._tag === "Success") return result.value;
    if (isAtomCommandInterrupted(result)) return null;
    return {
      error: thrownErrorMessage(squashAtomCommandFailure(result), m) ?? gt`Could not add foxdb.`,
    };
  };
}

/** The button that adds foxdb, and what came of it. */
function useAddControl(add: (() => Promise<AddOutcome>) | null) {
  const gt = useGT();
  const [adding, setAdding] = useState(false);
  const [outcome, setOutcome] = useState<AddOutcome>(null);
  const run = async () => {
    setAdding(true);
    setOutcome(null);
    setOutcome((await add?.()) ?? null);
    setAdding(false);
  };
  return {
    button: add && (
      <Button size="sm" variant="outline" disabled={adding} onClick={() => void run()}>
        {gt`Add foxdb to every agent`}
      </Button>
    ),
    message:
      outcome === null ? null : "error" in outcome ? (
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
      ),
  };
}

/** Stands in for foxdb among the MCP servers while no server runs it. */
export function FoxdbServer({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const add = useAddFoxdb(environmentId);
  const { missing, refresh } = useMissingFoxdbFolder(environmentId);
  return (
    <>
      <FoxdbServerRow add={add} />
      {missing === null ? null : (
        <div className="px-3 pb-3 sm:px-4">
          <FoxdbMissingFolder missing={missing} onCheck={refresh} />
        </div>
      )}
    </>
  );
}

export function FoxdbServerRow({ add }: { readonly add: (() => Promise<AddOutcome>) | null }) {
  const gt = useGT();
  const { button, message } = useAddControl(add);
  return (
    <SettingsRow
      title="foxdb"
      description={gt`Not added yet. It gives every agent Fox's index of your code, and its memories and handoffs.`}
      status={message}
      control={button}
    />
  );
}

export function FoxdbAgents({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const { button, message } = useAddControl(useAddFoxdb(environmentId));
  const { missing, refresh } = useMissingFoxdbFolder(environmentId);
  return (
    <div className="flex flex-col items-start gap-2 px-3 py-3 text-sm text-muted-foreground sm:px-4">
      {missing === null ? null : <FoxdbMissingFolder missing={missing} onCheck={refresh} />}
      <FoxdbUpdateNotice environmentId={environmentId} />
      {button ?? <p>{gt`This device may not change agents, so it cannot add foxdb to them.`}</p>}
      {message}
      <p>
        {gt`Agents you run in Fox get foxdb too, ${{ agent: DSH_LABEL }} included. Add that one in Settings → Providers → Add provider.`}
      </p>
    </div>
  );
}
