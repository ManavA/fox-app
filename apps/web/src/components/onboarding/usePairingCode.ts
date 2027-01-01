import {
  delegatableScopes,
  selectedPairingScopes,
} from "@t3tools/client-runtime/environment-access";
import type { AuthAccessSnapshot, AuthGrantScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { BrowserLinkOffer } from "@t3tools/contracts/pairing";
import * as DateTime from "effect/DateTime";
import { useEffect, useEffectEvent, useState } from "react";

import {
  pairingState,
  type PairingCode,
  type PairingState,
} from "../../onboarding/phonePairing.logic";
import { authEnvironment } from "../../state/auth";
import { pairingEnvironment } from "../../state/pairing";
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

interface OpenCode extends PairingCode {
  readonly way: BrowserLinkOffer["way"];
  /** Why it has no way through the relay, although one was asked for. */
  readonly why: NonNullable<BrowserLinkOffer["why"]> | null;
}

/** A pairing code that lives as long as the component: withdrawn when it unmounts. */
export function usePairingCode(
  environmentId: EnvironmentId,
  access: AuthAccessSnapshot,
  requestedScopes: ReadonlyArray<AuthGrantScope> | null = null,
  showCountdown = false,
  overRelay = false,
): {
  readonly credential: string | null;
  /** Set when the device comes in through the relay. */
  readonly way: BrowserLinkOffer["way"];
  readonly why: OpenCode["why"];
  readonly pairing: PairingState | { readonly state: "opening" | "failed" | "connecting" | "used" };
  readonly secondsLeft: number | null;
} {
  const session = useEnvironmentSessionState(environmentId).data;
  const create = useAtomCommand(authEnvironment.createPairingCredential, { reportFailure: false });
  const offer = useAtomCommand(pairingEnvironment.offerBrowserLink, { reportFailure: false });
  const revoke = useAtomCommand(authEnvironment.revokePairingLink, { reportFailure: false });
  const [sessionsBefore] = useState(
    () => new Set<string>(access.clientSessions.map(({ sessionId }) => sessionId)),
  );
  const [code, setCode] = useState<OpenCode | "failed" | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const open = useEffectEvent(async (): Promise<OpenCode | "failed"> => {
    // Without a label the device keeps its own name in the list.
    const scopes = selectedPairingScopes(requestedScopes, delegatableScopes(session));
    if (requestedScopes !== null && scopes.length !== requestedScopes.length) return "failed";
    const result = await create({ environmentId, input: { scopes } });
    if (result._tag !== "Success") return "failed";
    const { id, credential, expiresAt } = result.value;
    const offered = overRelay
      ? await offer({ environmentId, input: { pairingLinkId: id } })
      : undefined;
    const link = offered?._tag === "Success" ? offered.value : null;
    return {
      id,
      credential,
      expiresAtMs: DateTime.toEpochMillis(expiresAt),
      sessionsBefore,
      way: link?.way ?? null,
      why: overRelay && !link?.way ? (link?.why ?? "unreachable") : null,
    };
  });
  const withdraw = useEffectEvent((id: string) => void revoke({ environmentId, input: { id } }));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a live code on the server that must not outlast the view that shows it
  useEffect(() => {
    let gone = false;
    const opened = open();
    void opened.then((next) => {
      if (!gone) {
        setNowMs(Date.now());
        setCode(next);
      }
    });
    return () => {
      gone = true;
      void opened.then((next) => {
        if (next !== "failed") withdraw(next.id);
      });
    };
  }, []);

  const progress = useEnvironmentQuery(
    code === null || code === "failed" || code.way === null
      ? null
      : pairingEnvironment.browserLinkProgress({
          environmentId,
          input: { pairingLinkId: code.id },
        }),
  ).data;

  const expiresAtMs = code === null || code === "failed" ? null : code.expiresAtMs;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks the lifetime of the server credential on screen
  useEffect(() => {
    if (expiresAtMs === null) return;
    const timer = setTimeout(() => setNowMs(expiresAtMs), Math.max(0, expiresAtMs - Date.now()));
    const countdown = showCountdown
      ? setInterval(() => {
          const now = Date.now();
          setNowMs(now);
          if (now >= expiresAtMs) clearInterval(countdown);
        }, 1_000)
      : undefined;
    return () => {
      clearTimeout(timer);
      clearInterval(countdown);
    };
  }, [expiresAtMs, showCountdown]);

  if (code === null || code === "failed") {
    const state = code === null ? "opening" : "failed";
    return { credential: null, way: null, why: null, pairing: { state }, secondsLeft: null };
  }
  const pairing = pairingState(code, access, nowMs);
  return {
    credential: code.credential,
    way: code.way,
    why: code.why,
    pairing:
      pairing.state === "waiting" && (progress === "connecting" || progress === "used")
        ? { state: progress }
        : pairing,
    secondsLeft: Math.max(0, Math.ceil((code.expiresAtMs - nowMs) / 1_000)),
  };
}
