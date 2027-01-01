import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SuperAgentStatus } from "@t3tools/contracts/computerControl";
import { useMessages } from "gt-react";
import { createContext, useEffect, useEffectEvent, useState } from "react";

import { isElectron } from "../env";
import { computerControlEnvironment } from "./computerControl";
import { useServerConfigs } from "./entities";
import { primaryEnvironmentIdAtom } from "./primaryEnvironment";
import { useEnvironmentScope } from "./session";
import { useEnvironmentConnectedWithConfig } from "./environments";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { makeSuperAgentOff, superAgentOffAtom, superAgentSwitch } from "./superAgentOff";
import { useAtomCommand } from "./use-atom-command";

const superAgentOff = makeSuperAgentOff(appAtomRegistry);

export interface SuperAgentControl {
  readonly on: boolean;
  readonly availability: SuperAgentStatus["availability"];
  readonly untilQuit?: boolean;
  /** The desktop app's question waits for the person. */
  readonly asking: boolean;
  readonly error: string | null;
  readonly connected?: boolean;
  readonly inSettings?: boolean;
  /** Null when it cannot be switched from here: only this computer's own desktop app turns it on. */
  readonly change: ((on: boolean) => void) | null;
}

/** The environment a mode picker works on, for its Super agent mode switch. */
export const SuperAgentEnvironmentContext = createContext<EnvironmentId | null>(null);

export function useSuperAgentOn(environmentId: EnvironmentId | null): boolean {
  const configs = useServerConfigs();
  const off = useAtomValue(superAgentOffAtom);
  return (
    environmentId !== null &&
    configs.get(environmentId)?.superAgent?.on === true &&
    off.get(environmentId) !== "here"
  );
}

/** Sends a turn off again once the server that missed it is back. */
export function useRepeatSuperAgentOff(environmentId: EnvironmentId) {
  const on = useServerConfigs().get(environmentId)?.superAgent?.on === true;
  const connected = useEnvironmentConnectedWithConfig(environmentId);
  const turnOff = useAtomCommand(computerControlEnvironment.turnOffSuperAgent, {
    reportFailure: false,
  });
  const heard = useEffectEvent((isOn: boolean) =>
    superAgentOff.heard(environmentId, isOn, async () => {
      const result = await turnOff({ environmentId, input: {} });
      return result._tag === "Success" ? null : result;
    }),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- repeats a request when the connection returns
  useEffect(() => {
    if (connected) void heard(on);
  }, [connected, on]);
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
  const connected = useEnvironmentConnectedWithConfig(environmentId);
  const offs = useAtomValue(superAgentOffAtom);
  const off = environmentId === null ? undefined : offs.get(environmentId);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (environmentId === null || status === undefined) return null;
  const here = isThisApp ? window.desktopBridge?.turnOffSuperAgent : undefined;
  const isOn = status.on && off !== "here";
  const { usable, inSettings } = superAgentSwitch({
    on: isOn,
    ready: status.availability === "ready",
    connected,
    local: here !== undefined,
    mayTurnOn,
    mayTurnOff,
  });
  return {
    ...status,
    on: isOn,
    asking,
    error,
    connected,
    inSettings,
    change:
      usable && !asking
        ? (on) => {
            setAsking(on);
            setError(null);
            const send = async () => {
              const result = await (on ? turnOn : turnOff)({ environmentId, input: {} });
              return result._tag === "Success" ? null : squashAtomCommandFailure(result);
            };
            if (on) superAgentOff.forget(environmentId);
            void (on ? send() : superAgentOff.turnOff(environmentId, here, send))
              .then((failure) => {
                if (failure !== null) setError(errorDisplayMessage(failure, messages) ?? null);
              })
              .finally(() => setAsking(false));
          }
        : null,
  };
}
