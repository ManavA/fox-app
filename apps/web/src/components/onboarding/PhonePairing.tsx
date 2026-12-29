import { AuthAccessReadScope, AuthAccessWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T } from "gt-react";
import { useState } from "react";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import { welcomeOffersPhone } from "../../onboarding/welcomePage.logic";
import { phoneWayKey, StoredPhoneWay } from "../../onboarding/welcomeState";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useManagedPolicy } from "../../state/managedPolicy";
import { useEnvironmentScope } from "../../state/session";
import { Button } from "../ui/button";
import { PhonePairingDialog } from "./PhonePairingDialog";

/** A phone joins the computer that runs Fox, so only that one offers it. */
export function useOffersPhonePairing(environmentId: EnvironmentId | null) {
  const primaryId = usePrimaryEnvironmentId();
  const canRead = useEnvironmentScope(environmentId, AuthAccessReadScope);
  const canWrite = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  const policy = useManagedPolicy(environmentId);
  return welcomeOffersPhone({
    isPrimary: environmentId !== null && primaryId === environmentId,
    canPair: canRead && canWrite,
    policy,
  });
}

/** The button that pairs a phone or tablet with a code, and its dialog. */
export function PhonePairing({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const [storedWay, storeWay] = useLocalStorage(phoneWayKey(environmentId), null, StoredPhoneWay);
  // Fox restarts to open itself to other devices, then goes on where it was.
  const [resumed] = useState(storedWay);
  const [open, setOpen] = useState(resumed !== null);
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        <T>Pair a phone or tablet</T>
      </Button>
      {open ? (
        <PhonePairingDialog
          environmentId={environmentId}
          resumed={resumed}
          onRestart={storeWay}
          onClose={() => {
            storeWay(null);
            setOpen(false);
          }}
        />
      ) : null}
    </>
  );
}
