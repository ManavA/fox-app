import { minuteTick } from "@t3tools/client-runtime/clock";
import {
  createPairingEnvironmentAtoms,
  offersPairing,
  pairAccessLabels,
  pairedComputerProblems,
  pairedComputerStatus,
  removedWhileOffText,
} from "@t3tools/client-runtime/state/pairing";
import { AuthAccessWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PairedComputer } from "@t3tools/contracts/pairing";
import { useGT, useMessages } from "gt-react-native";
import { useState, useSyncExternalStore } from "react";
import { Alert, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { connectionAtomRuntime } from "../../connection/runtime";
import { useEnvironmentServerConfig } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";

const pairing = createPairingEnvironmentAtoms(connectionAtomRuntime);

/** Pairing itself needs both computers' screens, so a phone only lists and removes. */
export function PairedComputersSection({
  environmentId,
  environmentLabel,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const config = useEnvironmentServerConfig(environmentId);
  const supported =
    useEnvironmentScope(environmentId, AuthAccessWriteScope) && offersPairing(config);
  const state = useEnvironmentQuery(supported ? pairing.state({ environmentId, input: {} }) : null);
  const remove = useAtomCommand(pairing.remove);
  const [busy, setBusy] = useState(false);
  const now = useSyncExternalStore(
    minuteTick.subscribe,
    minuteTick.getSnapshot,
    minuteTick.getSnapshot,
  );
  const computers = state.data?.computers ?? [];
  if (computers.length === 0) return null;

  const removeComputer = async ({ environmentId: computer, label }: PairedComputer) => {
    setBusy(true);
    const result = await remove({ environmentId, input: { environmentId: computer } });
    setBusy(false);
    if (result._tag === "Success" && !result.value.toldThere) {
      Alert.alert(m(removedWhileOffText(label)));
    }
  };
  return (
    <View className="mt-5 gap-3">
      <SettingsSection title={gt`Computers paired with ${{ environment: environmentLabel }}`}>
        {computers.map((computer) => (
          <View key={computer.environmentId} className="flex-row items-center gap-3 p-4">
            <View className="flex-1 gap-0.5">
              <Text className="text-base font-t3-bold text-foreground">{computer.label}</Text>
              <Text className="text-xs text-foreground-muted">
                {pairedComputerStatus(computer, m, now)} · {m(pairAccessLabels[computer.access])}
              </Text>
              {pairedComputerProblems(computer, m).map((problem) => (
                <Text key={problem} className="text-xs text-foreground-muted">
                  {problem}
                </Text>
              ))}
            </View>
            <Button
              label={gt`Remove`}
              tone="danger"
              size="compact"
              disabled={busy}
              onPress={() =>
                Alert.alert(
                  gt`Remove ${{ label: computer.label }}?`,
                  gt`Neither computer can use the other one afterwards.`,
                  [
                    { text: gt`Cancel`, style: "cancel" },
                    {
                      text: gt`Remove`,
                      style: "destructive",
                      onPress: () => void removeComputer(computer),
                    },
                  ],
                )
              }
            />
          </View>
        ))}
      </SettingsSection>
    </View>
  );
}
