import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { msg } from "gt-i18n";

import { useMessages } from "../../i18n/messages.ts";
import { computerControlEnvironment } from "../../state/computerControl.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment, useEnvironmentScope } from "../../state/server.ts";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { alert } from "../../ui/uikit.ts";
import { ToggleRow } from "./controls.tsx";

/** A phone turns the mode off; only the desktop app on that computer turns it on. */
export function SuperAgentSection({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const status = useAtomValue(serverEnvironment.configValueAtom(environmentId))?.superAgent;
  const on = status?.on;
  const mayTurnOff = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  if (on === undefined) return null;
  const turnOff = async () => {
    const result = await runAtomCommand(
      appAtomRegistry,
      computerControlEnvironment.turnOffSuperAgent,
      { environmentId, input: {} },
      { reportFailure: false },
    );
    if (result._tag === "Success") return;
    alert(
      m(msg("Super agent mode")),
      errorDisplayMessage(squashAtomCommandFailure(result), m) ??
        m(msg("The action could not be completed. Try again.")),
    );
  };
  return (
    <GroupedSection>
      <ToggleRow
        title={m(msg("Super agent mode"))}
        description={
          on
            ? status?.untilQuit
              ? m(
                  msg(
                    "On for all threads until Fox closes on that computer: every agent has all permissions and Fox does not ask.",
                  ),
                )
              : m(msg("On for all threads: every agent has all permissions and Fox does not ask."))
            : m(msg("You can turn it on only in the Fox desktop app, on the computer it is for."))
        }
        value={on}
        disabled={!on || !mayTurnOff}
        onChange={(next) => {
          if (!next) void turnOff();
        }}
      />
    </GroupedSection>
  );
}
