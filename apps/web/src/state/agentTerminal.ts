import { requestConfirmDialog } from "../confirmDialog";
import { knownTerminalSessionsAtom } from "./terminalSessions";
import type { ServerConfig } from "@t3tools/contracts/server";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { KnownTerminalSession } from "@t3tools/client-runtime/state/terminal";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { AGENT_TERMINAL_ID } from "@t3tools/contracts/terminal";
import { getMessages, msg, useMessages } from "gt-react";

import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { focusTerminal } from "../lib/terminalFocus";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useTerminalUiStateStore } from "../terminalUiStateStore";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { environmentServerConfigsAtom } from "./server";
import { terminalEnvironment } from "./terminal";
import { useAtomCommand } from "./use-atom-command";

export function isAgentTerminalOpen(sessions: ReadonlyArray<KnownTerminalSession>): boolean {
  return sessions.some(
    ({ target, state }) =>
      target.terminalId === AGENT_TERMINAL_ID &&
      (state.status === "starting" || state.status === "running"),
  );
}

export function supportsTerminalContinuation(
  config: ServerConfig | undefined,
  thread: EnvironmentThreadShell,
): boolean {
  return Boolean(
    config?.environment.capabilities.threadContinueInTerminal &&
    config.providers.some(
      ({ instanceId, driver, enabled, opensInProgram }) =>
        instanceId === thread.modelSelection.instanceId &&
        enabled &&
        (opensInProgram ?? (driver === "claudeAgent" || driver === "codex")),
    ),
  );
}
export function readCanContinueInTerminal(thread: EnvironmentThreadShell): boolean {
  return supportsTerminalContinuation(
    appAtomRegistry.get(environmentServerConfigsAtom).get(thread.environmentId),
    thread,
  );
}
export async function confirmNativeReturn(thread: ScopedThreadRef, terminalId: string) {
  const state = appAtomRegistry
    .get(knownTerminalSessionsAtom(thread.environmentId, thread.threadId))
    ?.find((session) => session.target.terminalId === terminalId)?.state;
  if (state?.status === "exited" || state?.status === "error" || state?.summary?.programStatus)
    return true;
  const m = await getMessages();
  return (
    (await requestConfirmDialog(m(msg("Stop the program and continue in Fox view?")))) ?? false
  );
}

/** Moves a thread between Fox and its agent's own terminal session. */
export function useAgentTerminal() {
  const m = useMessages();
  const continueThread = useAtomCommand(terminalEnvironment.continueThread, {
    reportFailure: false,
  });
  const returnThread = useAtomCommand(terminalEnvironment.returnThread, { reportFailure: false });
  const ensureTerminal = useTerminalUiStateStore((state) => state.ensureTerminal);

  const report = (title: string, result: AtomCommandResult<unknown, unknown>) => {
    if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title,
        description: thrownErrorMessage(squashAtomCommandFailure(result), m) ?? undefined,
      }),
    );
  };
  const showTerminal = (threadRef: ScopedThreadRef) => {
    ensureTerminal(threadRef, AGENT_TERMINAL_ID, { open: true, active: true });
    focusTerminal(threadRef, AGENT_TERMINAL_ID);
  };
  const continueInTerminal = async (
    { environmentId, threadId }: ScopedThreadRef,
    show: (thread: ScopedThreadRef) => void = showTerminal,
  ) => {
    if (!appAtomRegistry.get(terminalEnvironment.continueThread.permissionAtom(environmentId))) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: m(msg("Could not continue in the terminal")),
          description: m(msg("Terminal access required")),
        }),
      );
      return;
    }
    const result = await continueThread({ environmentId, input: { threadId } });
    if (result._tag === "Success") show({ environmentId, threadId });
    else report(m(msg("Could not continue in the terminal")), result);
  };
  const returnToFox = async ({ environmentId, threadId }: ScopedThreadRef) => {
    if (!(await confirmNativeReturn({ environmentId, threadId }, AGENT_TERMINAL_ID))) return false;
    const result = await returnThread({ environmentId, input: { threadId } });
    report(m(msg("Could not return to Fox")), result);
    return result._tag === "Success";
  };
  return { continueInTerminal, returnToFox, showTerminal };
}
