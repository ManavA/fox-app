import { useAtomValue } from "@effect/atom-react";
import { minuteTick } from "@t3tools/client-runtime/clock";
import {
  createPairingEnvironmentAtoms,
  offersPairing,
  pairAccessLabels,
  pairedComputerProblems,
  pairedComputerStatus,
  removedWhileOffText,
} from "@t3tools/client-runtime/state/pairing";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { AuthAccessWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PairedComputer } from "@t3tools/contracts/pairing";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { useState, useSyncExternalStore } from "react";

import { connectionAtomRuntime } from "../../connection/runtime.ts";
import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment, useEnvironmentScope } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { alert, confirmAlert } from "../../ui/uikit.ts";

const pairing = createPairingEnvironmentAtoms(connectionAtomRuntime);

/** apps/mobile's PairedComputersSection. */
export function PairedComputersSection({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const offered = useAtomValue(serverEnvironment.configValueAtom(environmentId), offersPairing);
  const allowed = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  return offered && allowed ? <PairedComputers environmentId={environmentId} /> : null;
}

function PairedComputers({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const state = AsyncResult.getOrElse(
    useAtomValue(pairing.state({ environmentId, input: {} })),
    () => null,
  );
  const [busy, setBusy] = useState(false);
  const now = useSyncExternalStore(
    minuteTick.subscribe,
    minuteTick.getSnapshot,
    minuteTick.getSnapshot,
  );
  const computers = state?.computers ?? [];
  if (computers.length === 0) return null;

  const removeComputer = async ({ environmentId: computer, label }: PairedComputer) => {
    const confirmed = await confirmAlert({
      title: m(msg`Remove ${{ label }}?`),
      message: m(msg("Neither computer can use the other one afterwards.")),
      confirmTitle: m(msg("Remove")),
      destructive: true,
    });
    if (!confirmed) return;
    setBusy(true);
    const result = await runAtomCommand(appAtomRegistry, pairing.remove, {
      environmentId,
      input: { environmentId: computer },
    });
    setBusy(false);
    if (result._tag === "Success" && !result.value.toldThere) {
      alert(label, m(removedWhileOffText(label)));
    }
  };
  return (
    <GroupedSection title={m(msg("Paired computers"))}>
      {computers.map((computer) => (
        <GroupedRow
          key={computer.environmentId}
          title={computer.label}
          subtitle={[
            `${pairedComputerStatus(computer, m, now)} · ${m(pairAccessLabels[computer.access])}`,
            ...pairedComputerProblems(computer, m),
          ].join("\n")}
          accessory={
            <Button
              label={m(msg("Remove"))}
              tone="text"
              compact
              disabled={busy}
              onPress={() => void removeComputer(computer)}
            />
          }
        />
      ))}
    </GroupedSection>
  );
}
