import {
  createPairingEnvironmentAtoms,
  offersPairing,
} from "@t3tools/client-runtime/state/pairing";
import { AuthAccessWriteScope } from "@t3tools/contracts/auth";

import { connectionAtomRuntime } from "../connection/runtime";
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
