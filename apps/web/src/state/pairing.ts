import {
  createPairingEnvironmentAtoms,
  offersPairing,
} from "@t3tools/client-runtime/state/pairing";
import { useAtomValue } from "@effect/atom-react";
import { AuthAccessWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PairedComputer } from "@t3tools/contracts/pairing";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import { connectionAtomRuntime } from "../connection/runtime";
import { environmentAtomList, environmentIdsKey } from "./environmentAtomList";
import { useEnvironments } from "./environments";
import { useEnvironmentsWithScope } from "./session";

export const pairingEnvironment = createPairingEnvironmentAtoms(connectionAtomRuntime);

/** The connected environments whose paired computers this client may manage. */
export function usePairingHosts() {
  const { environments } = useEnvironments();
  const supported = environments.filter(
    ({ connection, serverConfig }) =>
      connection.phase === "connected" && offersPairing(serverConfig),
  );
  const managed = useEnvironmentsWithScope(supported, AuthAccessWriteScope);
  return supported.filter(({ environmentId }) => managed.has(environmentId));
}

const pairingStatesAtom = environmentAtomList("pairing:states", (environmentId) =>
  pairingEnvironment.state({ environmentId, input: {} }),
);

/** The paired computers of each environment that tells this client, pushed as they come and go. */
export function usePairedComputers(): ReadonlyMap<EnvironmentId, ReadonlyArray<PairedComputer>> {
  const hosts = usePairingHosts().map(({ environmentId }) => environmentId);
  const states = useAtomValue(pairingStatesAtom(environmentIdsKey(hosts)));
  return new Map(
    states.flatMap((state, index) => {
      const snapshot = AsyncResult.getOrElse(state, () => null);
      return snapshot === null ? [] : [[hosts[index]!, snapshot.computers] as const];
    }),
  );
}
