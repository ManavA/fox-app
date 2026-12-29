import { programsRunningText, resolveMarkedText } from "@t3tools/client-runtime/errors";
import { getMessages, msg } from "gt-react-native";

import * as Dialog from "../components/ui/Dialog";

/** Names the programs of agents that still run and asks whether Fox may stop them. */
export async function askToStopPrograms(programs: ReadonlyArray<string>): Promise<boolean> {
  const m = await getMessages();
  return new Promise((resolve) => {
    void Dialog.confirm({
      title: m(msg("Stop them first?")),
      message: resolveMarkedText(programsRunningText(programs), m),
      confirmText: m(msg("Stop and continue")),
      destructive: true,
      onConfirm: () => resolve(true),
      onCancel: () => resolve(false),
    });
  });
}
