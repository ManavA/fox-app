import {
  delegatableScopes,
  selectedPairingScopes,
} from "@t3tools/client-runtime/environment-access";
import type { AuthAccessSnapshot, AuthGrantScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import { useEffect, useEffectEvent, useState } from "react";

import {
  pairingState,
  type PairingCode,
  type PairingState,
} from "../../onboarding/phonePairing.logic";
import { authEnvironment } from "../../state/auth";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentSessionState } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";

/** The devices and open codes of this computer. Null while they are being read. */
export function useAccess(environmentId: EnvironmentId): AuthAccessSnapshot | null {
  const { data } = useEnvironmentQuery(
    authEnvironment.accessChanges({ environmentId, input: null }),
  );
  return data?.type === "snapshot" ? data.payload : null;
}

/** A pairing code that lives as long as the component: withdrawn when it unmounts. */
export function usePairingCode(
  environmentId: EnvironmentId,
  access: AuthAccessSnapshot,
  requestedScopes: ReadonlyArray<AuthGrantScope> | null = null,
): {
  readonly credential: string | null;
  readonly pairing: PairingState | { readonly state: "opening" | "failed" };
} {
  const session = useEnvironmentSessionState(environmentId).data;
  const create = useAtomCommand(authEnvironment.createPairingCredential, { reportFailure: false });
  const revoke = useAtomCommand(authEnvironment.revokePairingLink, { reportFailure: false });
  const [sessionsBefore] = useState(
    () => new Set<string>(access.clientSessions.map(({ sessionId }) => sessionId)),
  );
  const [code, setCode] = useState<PairingCode | "failed" | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const open = useEffectEvent(async (): Promise<PairingCode | "failed"> => {
    // Without a label the device keeps its own name in the list.
    const scopes = selectedPairingScopes(requestedScopes, delegatableScopes(session));
    if (requestedScopes !== null && scopes.length !== requestedScopes.length) return "failed";
    const result = await create({ environmentId, input: { scopes } });
    if (result._tag !== "Success") return "failed";
    const { id, credential, expiresAt } = result.value;
    return { id, credential, expiresAtMs: DateTime.toEpochMillis(expiresAt), sessionsBefore };
  });
  const withdraw = useEffectEvent((id: string) => void revoke({ environmentId, input: { id } }));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a live code on the server that must not outlast the view that shows it
  useEffect(() => {
    let gone = false;
    const opened = open();
    void opened.then((next) => {
      if (!gone) setCode(next);
    });
    return () => {
      gone = true;
      void opened.then((next) => {
        if (next !== "failed") withdraw(next.id);
      });
    };
  }, []);

  const expiresAtMs = code === null || code === "failed" ? null : code.expiresAtMs;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- timer for the moment the code stops working
  useEffect(() => {
    if (expiresAtMs === null) return;
    const timer = setTimeout(() => setNowMs(expiresAtMs), Math.max(0, expiresAtMs - Date.now()));
    return () => clearTimeout(timer);
  }, [expiresAtMs]);

  if (code === null) return { credential: null, pairing: { state: "opening" } };
  if (code === "failed") return { credential: null, pairing: { state: "failed" } };
  return { credential: code.credential, pairing: pairingState(code, access, nowMs) };
}
