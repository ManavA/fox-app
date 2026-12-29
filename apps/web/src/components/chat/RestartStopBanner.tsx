import { mSource, msg } from "gt-react";
import { RotateCwIcon } from "lucide-react";

import type { RestartStop } from "@t3tools/client-runtime/state/thread-execution";

import type { MessageResolver } from "../../i18n/messages";
import { Button } from "../ui/button";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";

/** Shown while the thread's last run is the one a restart of the server cut short. */
export function restartStopBannerItem(
  input: {
    readonly stop: RestartStop;
    readonly disabled: boolean;
    readonly onContinue: () => void;
    readonly onSendAgain: (text: string) => void;
  },
  resolve: MessageResolver = mSource,
): ComposerBannerStackItem {
  const { stop } = input;
  const continues = stop.action === "continue";
  return {
    id: "restart-stop",
    variant: "info",
    icon: <RotateCwIcon />,
    title: resolve(msg("Fox restarted while this was running.")),
    description:
      !continues && stop.hasAttachments ? resolve(msg("Add the attachments again.")) : undefined,
    actions: (
      <Button
        size="xs"
        variant="ghost"
        disabled={input.disabled}
        onClick={() => (continues ? input.onContinue() : input.onSendAgain(stop.text))}
      >
        {continues ? resolve(msg("Continue")) : resolve(msg("Send again"))}
      </Button>
    ),
  };
}
