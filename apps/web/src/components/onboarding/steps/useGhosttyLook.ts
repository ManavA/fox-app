import type { TerminalLook } from "@t3tools/contracts/terminalLook";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { settlePromise, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { useGT, useMessages } from "gt-react";
import { useEffect, useState } from "react";

import { applyTerminalLookWithUndo, findTerminalLook } from "../../../lib/terminalLook";
import { toastManager } from "../../ui/toast";

/** This computer's Ghostty look. It lives with the page, so Undo survives a visit to other steps. */
export function useGhosttyLook(enabled: boolean) {
  const gt = useGT();
  const m = useMessages();
  const [look, setLook] = useState<TerminalLook | null>(null);
  const [undo, setUndo] = useState<(() => Promise<void>) | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the desktop app once whether this computer has a Ghostty config
  useEffect(() => {
    if (!enabled) return;
    let current = true;
    void settlePromise(findTerminalLook).then((result) => {
      if (current && result._tag === "Success") setLook(result.value);
    });
    return () => {
      current = false;
    };
  }, [enabled]);

  const run = async (change: () => Promise<(() => Promise<void>) | null>) => {
    setIsBusy(true);
    const result = await settlePromise(change);
    setIsBusy(false);
    if (result._tag === "Success") {
      setUndo(() => result.value);
      return;
    }
    toastManager.add({
      type: "error",
      title: gt`Could not use that look.`,
      description: thrownErrorMessage(squashAtomCommandFailure(result), m),
    });
  };
  return {
    look,
    isBusy,
    use: () => {
      if (look !== null) void run(() => applyTerminalLookWithUndo(look, m));
    },
    undo:
      undo === null
        ? null
        : () =>
            void run(async () => {
              await undo();
              return null;
            }),
  };
}
export type GhosttyLook = ReturnType<typeof useGhosttyLook>;
