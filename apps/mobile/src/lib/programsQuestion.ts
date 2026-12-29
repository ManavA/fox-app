import { programsQuestionText } from "@t3tools/client-runtime/errors";
import type { AgentProgram } from "@t3tools/contracts/agentPrograms";
import { getMessages } from "gt-react-native";

import * as Dialog from "../components/ui/Dialog";

/** Shows every program of agents that still runs and asks whether Fox may stop them. */
export async function askToStopPrograms(programs: ReadonlyArray<AgentProgram>): Promise<boolean> {
  const { title, message, confirm } = programsQuestionText(programs, await getMessages());
  return new Promise((resolve) => {
    void Dialog.confirm({
      title,
      message,
      confirmText: confirm,
      destructive: true,
      onConfirm: () => resolve(true),
      onCancel: () => resolve(false),
    });
  });
}
