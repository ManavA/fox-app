import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT, useMessages } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import { computerControlEnvironment } from "../../state/computerControl";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";

/** A phone turns the mode off; only the desktop app on that computer turns it on. */
export function SuperAgentSection({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const messages = useMessages();
  const status = useAtomValue(serverEnvironment.configValueAtom(environmentId))?.superAgent;
  const on = status?.on;
  const mayTurnOff = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const turnOff = useAtomCommand(computerControlEnvironment.turnOffSuperAgent, {
    reportFailure: false,
  });
  if (on === undefined) return null;
  return (
    <SettingsSection>
      <SettingsSwitchRow
        icon="bolt.circle"
        label={gt`Super agent mode`}
        subtitle={
          on
            ? status?.untilQuit
              ? gt`On for all threads until Fox closes on that computer: every agent has all permissions and Fox does not ask.`
              : gt`On for all threads: every agent has all permissions and Fox does not ask.`
            : gt`You can turn it on only in the Fox desktop app, on the computer it is for.`
        }
        value={on}
        disabled={!on || !mayTurnOff}
        onValueChange={(next) => {
          if (next) return;
          void turnOff({ environmentId, input: {} }).then((result) => {
            if (result._tag === "Success") return;
            Dialog.alert(
              gt`Super agent mode`,
              errorDisplayMessage(squashAtomCommandFailure(result), messages) ??
                gt`The action could not be completed. Try again.`,
            );
          });
        }}
      />
    </SettingsSection>
  );
}
