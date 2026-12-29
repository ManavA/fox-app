import { programsQuestionText } from "@t3tools/client-runtime/errors";
import type { AgentProgram } from "@t3tools/contracts/agentPrograms";

import { m } from "../i18n/messages.ts";
import { confirmAlert } from "../ui/uikit.ts";

/** Shows every program of agents that still runs and asks whether Fox may stop them. */
export const askToStopPrograms = (programs: ReadonlyArray<AgentProgram>) => {
  const { title, message, confirm } = programsQuestionText(programs, m);
  return confirmAlert({ title, message, confirmTitle: confirm, destructive: true });
};
