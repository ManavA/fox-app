import type { SessionHandoffTarget } from "@t3tools/client-runtime/environment-access";
import { AuthOrchestrationReadScope, AuthTerminalReadScope } from "@t3tools/contracts/auth";
import { useGT } from "gt-react";
import { SmartphoneIcon } from "lucide-react";
import { useState } from "react";
import { useEnvironmentScope } from "../../state/session";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useOffersPhonePairing } from "./PhonePairing";
import { PhonePairingDialog } from "./PhonePairingDialog";

export function OpenSessionOnDevice({ chat }: { readonly chat: SessionHandoffTarget }) {
  const gt = useGT();
  const canPair = useOffersPhonePairing(chat.environmentId);
  const canRead = useEnvironmentScope(chat.environmentId, AuthOrchestrationReadScope);
  const canReadTerminal = useEnvironmentScope(
    chat.terminalId === undefined ? null : chat.environmentId,
    AuthTerminalReadScope,
  );
  const [open, setOpen] = useState(false);
  if (!canPair || !canRead || (chat.terminalId !== undefined && !canReadTerminal)) return null;
  return (
    <>
      <SharedTooltipTrigger
        label={gt`Open on another device`}
        render={
          <Button
            data-quiet-chat-header
            variant="ghost"
            size="icon-sm"
            aria-label={gt`Open on another device`}
            onClick={() => setOpen(true)}
          />
        }
      >
        <SmartphoneIcon />
      </SharedTooltipTrigger>
      {open ? (
        <PhonePairingDialog
          environmentId={chat.environmentId}
          chat={chat}
          resumed={null}
          onRestart={() => {}}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}
