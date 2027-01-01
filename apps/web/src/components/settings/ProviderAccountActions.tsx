import { T, useGT } from "gt-react";
import { useState } from "react";

import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";

export function ProviderAccountActions({
  name,
  computer,
  sharedCopilot = false,
  disabled,
  canSwitch = true,
  onSignOut,
}: {
  readonly name: string;
  readonly computer: string | null;
  readonly sharedCopilot?: boolean;
  readonly disabled: boolean;
  readonly canSwitch?: boolean;
  readonly onSignOut?: (switchAccount: boolean) => void;
}) {
  const gt = useGT();
  const [action, setAction] = useState<"switch" | "signOut" | null>(null);
  return (
    <div className="flex flex-wrap gap-2">
      <Button
        size="sm"
        variant="outline"
        disabled={!onSignOut || disabled || !canSwitch}
        onClick={() => setAction("switch")}
      >
        <T>Switch account</T>
      </Button>
      <Button
        size="sm"
        variant="outline"
        disabled={!onSignOut || disabled}
        onClick={() => setAction("signOut")}
      >
        <T>Sign out</T>
      </Button>
      <AlertDialog
        open={action !== null}
        onOpenChange={(open) => {
          if (!open) setAction(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{gt`Sign out of ${{ agent: name }}?`}</AlertDialogTitle>
            <AlertDialogDescription>
              {computer === null
                ? gt`This may also sign you out of ${{ agent: name }} in the command line on this computer.`
                : gt`This may also sign you out of ${{ agent: name }} in the command line on ${{ computer }}.`}{" "}
              <T>This stops running chats that share this sign-in. Chat history is kept.</T>
              {sharedCopilot ? (
                <>
                  {" "}
                  <T>GitHub Copilot agents that share this sign-in will also be signed out.</T>
                </>
              ) : null}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              variant="destructive"
              disabled={disabled}
              onClick={() => {
                const switchAccount = action === "switch";
                setAction(null);
                onSignOut?.(switchAccount);
              }}
            >
              {action === "switch" ? <T>Switch account</T> : <T>Sign out</T>}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </div>
  );
}
