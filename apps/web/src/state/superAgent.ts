import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SuperAgentStatus } from "@t3tools/contracts/computerControl";
import { useMessages } from "gt-react";
import { createContext, useState } from "react";

import { isElectron } from "../env";
import { computerControlEnvironment } from "./computerControl";
import { useServerConfigs } from "./entities";
import { primaryEnvironmentIdAtom } from "./primaryEnvironment";
import { useEnvironmentScope } from "./session";
import { useAtomCommand } from "./use-atom-command";

export interface SuperAgentControl {
  readonly on: boolean;
  readonly availability: SuperAgentStatus["availability"];
  readonly untilQuit?: boolean;
  /** The desktop app's question waits for the person. */
  readonly asking: boolean;
  readonly error: string | null;
  /** Null when it cannot be switched from here: only this computer's own desktop app turns it on. */
  readonly change: ((on: boolean) => void) | null;
}

/** The environment a mode picker works on, for its Super agent mode switch. */
export const SuperAgentEnvironmentContext = createContext<EnvironmentId | null>(null);

export function useSuperAgentOn(environmentId: EnvironmentId | null): boolean {
  const configs = useServerConfigs();
  return environmentId !== null && configs.get(environmentId)?.superAgent?.on === true;
}

/** Null for a server without the mode. */
export function useSuperAgentMode(environmentId: EnvironmentId | null): SuperAgentControl | null {
  const messages = useMessages();
  const configs = useServerConfigs();
  const status = environmentId === null ? undefined : configs.get(environmentId)?.superAgent;
  const isThisApp = useAtomValue(primaryEnvironmentIdAtom) === environmentId && isElectron;
  const mayTurnOn = useEnvironmentScope(environmentId, AuthSettingsWriteScope) && isThisApp;
  const mayTurnOff = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const turnOn = useAtomCommand(computerControlEnvironment.turnOnSuperAgent);
  const turnOff = useAtomCommand(computerControlEnvironment.turnOffSuperAgent);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (environmentId === null || status === undefined) return null;
  const allowed = status.on ? mayTurnOff : mayTurnOn && status.availability === "ready";
  return {
    ...status,
    asking,
    error,
    change:
      allowed && !asking
        ? (on) => {
            setAsking(on);
            setError(null);
            void (on ? turnOn : turnOff)({ environmentId, input: {} })
              .then((result) => {
                if (result._tag === "Success") return;
                const failure = squashAtomCommandFailure(result);
                setError(errorDisplayMessage(failure, messages) ?? null);
              })
              .finally(() => setAsking(false));
          }
        : null,
  };
}
