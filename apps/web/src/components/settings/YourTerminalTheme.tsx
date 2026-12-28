import { T, useGT } from "gt-react";

import type { GhosttyLook } from "../onboarding/steps/useGhosttyLook";
import { TerminalLookRow } from "./TerminalLookCard";

/** The colours of the person's own terminal, as a theme for the app. */
export function YourTerminalTheme({ ghostty }: { readonly ghostty: GhosttyLook }) {
  const gt = useGT();
  if (ghostty.look === null) {
    return (
      <p className="text-xs text-muted-foreground">
        <T>
          Your terminal: no Ghostty look was found on this computer. You can import an iTerm2 color
          file instead.
        </T>
      </p>
    );
  }
  return (
    <TerminalLookRow
      look={ghostty.look}
      actionLabel={gt`Use my terminal's look`}
      disabled={ghostty.isBusy}
      onUse={ghostty.use}
      onUndo={ghostty.undo}
    />
  );
}
