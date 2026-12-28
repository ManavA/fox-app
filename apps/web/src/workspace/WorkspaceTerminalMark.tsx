import { useAtomValue } from "@effect/atom-react";
import { AuthTerminalReadScope } from "@t3tools/contracts/auth";
import type { TerminalTabInfo } from "@t3tools/contracts/terminal";
import * as Atom from "effect/reactivity/Atom";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  NATIVE_TERMINAL_AGENTS,
  readNativeTerminalId,
  type TerminalProgramStatus,
} from "@t3tools/contracts/terminal";
import { terminalProgramStatusLabel } from "@t3tools/shared/terminalLabelsCopy";
import { msg, useMessages } from "gt-react";
import { CircleAlertIcon, CircleDotIcon, CircleIcon } from "lucide-react";
import { TERMINAL_PROGRAM_COLOR_CLASS } from "../components/terminal/TerminalProgramIcon";
import { cn } from "../lib/utils";
import { useEnvironmentScope } from "../state/session";
import { terminalEnvironment } from "../state/terminal";
import { useKnownTerminalSessions } from "../state/terminalSessions";

const NO_SAVED_TITLE = Atom.make(AsyncResult.initial<TerminalTabInfo, never>());

export function useWorkspaceTerminal(thread: ScopedThreadRef, terminalId: string | undefined) {
  const m = useMessages();
  const sessions = useKnownTerminalSessions({
    environmentId: terminalId ? thread.environmentId : null,
    threadId: terminalId ? thread.threadId : null,
  });
  const session = sessions?.find(({ target }) => target.terminalId === terminalId);
  const native = terminalId === undefined ? null : readNativeTerminalId(terminalId);
  const canRead = useEnvironmentScope(
    native === null ? null : thread.environmentId,
    AuthTerminalReadScope,
  );
  const saved = useAtomValue(
    canRead && session === undefined && terminalId !== undefined
      ? terminalEnvironment.inspectTab({
          environmentId: thread.environmentId,
          input: { threadId: thread.threadId, terminalId },
        })
      : NO_SAVED_TITLE,
  );
  if (terminalId === undefined) return null;
  return {
    title:
      session?.state.summary?.label ??
      (saved._tag === "Success" ? saved.value.title : null) ??
      (native ? NATIVE_TERMINAL_AGENTS[native.agent].label : m(msg("Terminal"))),
    status: session?.state.summary?.programStatus,
  };
}

export function WorkspaceTerminalMark({ status }: { status: TerminalProgramStatus | undefined }) {
  const m = useMessages();
  if (status === undefined) return null;
  const Mark =
    status.state === "working"
      ? CircleDotIcon
      : status.state === "blocked" || status.state === "error"
        ? CircleAlertIcon
        : CircleIcon;
  return (
    <Mark
      role="img"
      aria-label={terminalProgramStatusLabel(status, m)}
      className={cn("size-3.5 shrink-0", TERMINAL_PROGRAM_COLOR_CLASS[status.state])}
    />
  );
}
