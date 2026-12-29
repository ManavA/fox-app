import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { FoxAgent } from "@t3tools/contracts/fox";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useGT } from "gt-react";

import { foxAgents, foxdbStatus } from "../../state/projects";
import { FoxdbInstallText, FoxdbMissingFolder } from "./FoxdbInstallation";
import { FoxNotice } from "./FoxNotice";

/** What to do when agents get no FoxDB or no Fox skills. Nothing when all is well. */
export function FoxProblemText({
  agents,
  bundled,
}: {
  readonly agents: ReadonlyArray<FoxAgent>;
  readonly bundled: boolean;
}) {
  const gt = useGT();
  const noFoxdb = agents.some(({ foxdb }) => foxdb === "missing" || foxdb === "broken");
  const noSkills = agents.some(({ skills }) => skills === "unsupported");
  if (!noFoxdb && !noSkills) return null;
  return (
    <FoxNotice>
      {noFoxdb ? (
        <>
          <p>{gt`FoxDB does not run on this computer, so agents work without it.`}</p>
          <FoxdbInstallText bundled={bundled} />
        </>
      ) : null}
      {noSkills ? (
        <p>{gt`Fox could not save its skills, so agents work without Fox skills. Check that this computer has free disk space, then restart Fox.`}</p>
      ) : null}
    </FoxNotice>
  );
}

export function FoxAgentProblem({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const agentsAtom = foxAgents({ environmentId, input: {} });
  const statusAtom = foxdbStatus({ environmentId, input: {} });
  const agents = AsyncResult.getOrElse(useAtomValue(agentsAtom), () => null);
  const selection = AsyncResult.getOrElse(useAtomValue(statusAtom), () => null)?.selection ?? null;
  const refreshAgents = useAtomRefresh(agentsAtom);
  const refreshStatus = useAtomRefresh(statusAtom);
  if (agents === null) return null;
  const missing = selection?.missingFolder;
  return missing !== undefined && agents.some(({ foxdb }) => foxdb === "away") ? (
    <FoxdbMissingFolder
      missing={missing}
      onCheck={() => {
        refreshStatus();
        refreshAgents();
      }}
    />
  ) : (
    <FoxProblemText agents={agents} bundled={selection !== null} />
  );
}
