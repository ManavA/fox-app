import { pairingFailureText } from "@t3tools/client-runtime/state/pairing";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { PairingError, type PairingRelayInput } from "@t3tools/contracts/pairing";
import * as Schema from "effect/Schema";
import { T, useMessages } from "gt-react";
import { useState } from "react";

import { pairingEnvironment } from "~/state/pairing";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "./ui/button";

const isPairingError = Schema.is(PairingError);

export function useChangePairingRelay(environmentId: EnvironmentId) {
  const m = useMessages();
  const setRelay = useAtomCommand(pairingEnvironment.setRelay, { reportFailure: false });
  const [problem, setProblem] = useState<string | null>(null);
  const change = async (input: PairingRelayInput) => {
    setProblem(null);
    const done = await setRelay({ environmentId, input });
    if (done._tag === "Success") return true;
    if (isAtomCommandInterrupted(done)) return false;
    const failure = squashAtomCommandFailure(done);
    setProblem(pairingFailureText(isPairingError(failure) ? failure : { reason: "storage" }, m));
    return false;
  };
  return { change, problem };
}

export function RelayPrivacyNote() {
  return (
    <T>
      The relay can see which devices connect, when, their IP addresses, and how much data they
      send. It cannot read the content.
    </T>
  );
}

export function RelayOptIn({
  environmentId,
  enabled,
  onReady,
}: {
  readonly environmentId: EnvironmentId;
  readonly enabled: boolean;
  readonly onReady?: () => void;
}) {
  const { change, problem } = useChangePairingRelay(environmentId);
  const [busy, setBusy] = useState(false);
  const connect = async () => {
    if (enabled) {
      onReady?.();
      return;
    }
    setBusy(true);
    if (await change({ on: true })) onReady?.();
    setBusy(false);
  };
  return (
    <div className="flex flex-col items-start gap-2">
      <p className="text-xs text-muted-foreground">
        <RelayPrivacyNote />
      </p>
      <Button size="sm" variant="outline" disabled={busy} onClick={() => void connect()}>
        <T>Connect from anywhere</T>
      </Button>
      {problem === null ? null : (
        <p role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      )}
    </div>
  );
}
