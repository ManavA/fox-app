import { programsRunningText, resolveMarkedText } from "@t3tools/client-runtime/errors";
import { msg } from "gt-i18n";

import { m } from "../i18n/messages.ts";
import { confirmAlert } from "../ui/uikit.ts";

/** Names the programs of agents that still run and asks whether Fox may stop them. */
export const askToStopPrograms = (programs: ReadonlyArray<string>) =>
  confirmAlert({
    title: m(msg("Stop them first?")),
    message: resolveMarkedText(programsRunningText(programs), m),
    confirmTitle: m(msg("Stop and continue")),
    destructive: true,
  });
