import { programsRunningText, resolveMarkedText } from "@t3tools/client-runtime/errors";
import type { AgentProgram } from "@t3tools/contracts/agentPrograms";
import { getMessages, msg } from "gt-react";

import { AgentProgramList } from "../components/chat/AgentProgramList";
import { requestConfirmDialog } from "../confirmDialog";

/** Shows every program of agents that still runs and asks whether Fox may stop them. */
export async function askToStopPrograms(
  programs: ReadonlyArray<AgentProgram>,
  action: "undo" | "continue" = "continue",
  view?: Window,
): Promise<boolean> {
  const m = await getMessages();
  const options = { variant: "destructive", initialFocus: "cancel" } as const;
  const agreed = await (programs.length === 0
    ? requestConfirmDialog(
        resolveMarkedText(programsRunningText(programs), m),
        { ...options, confirmLabel: m(msg("Continue anyway")) },
        view,
      )
    : requestConfirmDialog(
        m(
          msg(
            "These programs of agents still run and can change this folder. You may be using some of them yourself. Stop them first?",
          ),
        ),
        {
          ...options,
          details: <AgentProgramList programs={programs} />,
          confirmLabel: action === "undo" ? m(msg("Stop and undo")) : m(msg("Stop and continue")),
        },
        view,
      ));
  return agreed === true;
}
