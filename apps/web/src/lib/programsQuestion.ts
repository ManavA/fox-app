import { programsRunningText, resolveMarkedText } from "@t3tools/client-runtime/errors";
import { getMessages, msg } from "gt-react";

import { requestConfirmDialog } from "../confirmDialog";

/** Names the programs of agents that still run and asks whether Fox may stop them. */
export async function askToStopPrograms(
  programs: ReadonlyArray<string>,
  action: "undo" | "continue" = "continue",
  view?: Window,
): Promise<boolean> {
  const m = await getMessages();
  const agreed = await requestConfirmDialog(
    `${resolveMarkedText(programsRunningText(programs), m)} ${m(msg("Stop them first?"))}`,
    {
      variant: "destructive",
      initialFocus: "cancel",
      confirmLabel: action === "undo" ? m(msg("Stop and undo")) : m(msg("Stop and continue")),
    },
    view,
  );
  return agreed === true;
}
