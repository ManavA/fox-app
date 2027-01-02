import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { T, useGT } from "gt-react";
import { XIcon } from "lucide-react";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";

import { getCommandPaletteOpener } from "../commandPaletteStore";
import { isEditableFocused } from "../lib/editableFocus";
import { requestWorkspaceContentFocus } from "../lib/workspaceFocus";
import { useCloseAppModal } from "./sidebar/mainAppLocation";
import { usePageArea } from "./usePageArea";
import { GlobalVoiceInputIndicator } from "./chat/GlobalVoiceInputIndicator";
import { Button } from "./ui/button";
import { WorkWindow } from "./ui/WorkWindow";
import { closeOpenPopups } from "./ui/open-popups";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";

export function AppRouteModal({
  label,
  windowId = "settings",
  actionsRef,
  children,
}: {
  label: string;
  windowId?: string;
  actionsRef?: RefObject<DialogPrimitive.Root.Actions | null>;
  children: ReactNode;
}) {
  const closeAppModal = useCloseAppModal();
  const [open, setOpen] = useState(true);
  const closeReasonRef = useRef<DialogPrimitive.Root.ChangeEventReason | null>(null);
  // Focus the surface, not its first control: no stray focus ring, no phone keyboard.
  // On close, return focus to the opener only after a keyboard close (Esc, or a shortcut that
  // closes through `actionsRef`); after a pointer close it would paint a focus ring.
  const popupRef = useRef<HTMLDivElement>(null);
  const [opener] = useState(
    () =>
      getCommandPaletteOpener() ??
      (document.activeElement instanceof HTMLElement ? document.activeElement : null),
  );
  const router = useRouter();
  const area = usePageArea();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- popups opened before a keyboard shortcut opened the modal would stay drawn above it
  useEffect(closeOpenPopups, []);
  // Leaving the page without closing (Navigation: Back) unmounts a focused field during a
  // commit, when React no longer delivers its blur, so commit-on-blur rows would drop what was
  // typed. Blur text fields before the navigation renders; other controls keep their focus.
  // Not onBeforeNavigate: the router skips it while a past redirect is still recorded.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- router listener that blurs a field before navigation unmounts it
  useEffect(
    () =>
      router.subscribe("onBeforeLoad", ({ pathChanged }) => {
        const focused = document.activeElement;
        if (pathChanged && focused?.matches("input, textarea, [contenteditable]")) {
          blurFocusedWithin(popupRef.current);
        }
      }),
    [router],
  );

  return (
    <DialogPrimitive.Root
      modal={false}
      open={open}
      actionsRef={actionsRef}
      // Portaled layers outside this tree (toasts, Clerk, confirm dialogs) are not backdrop presses.
      disablePointerDismissal
      onOpenChange={(nextOpen, eventDetails) => {
        if (nextOpen) return;
        // Base UI's dismiss handler fires on held Esc repeats after a nested popup closes.
        if (eventDetails.reason === "escape-key" && eventDetails.event.repeat) {
          return eventDetails.cancel();
        }
        // Some IMEs cancel composition with an Escape that reports keyCode 229.
        if (
          eventDetails.reason === "escape-key" &&
          (eventDetails.event.isComposing || eventDetails.event.keyCode === 229)
        ) {
          return eventDetails.cancel();
        }
        // Esc from a layer outside Base UI (Clerk's modals) is that layer's to handle. The sidebar
        // and the tabs are no layer: a click there takes the focus, and Esc still leaves the page.
        const target = eventDetails.event.target;
        if (
          eventDetails.reason === "escape-key" &&
          target !== document.body &&
          target instanceof Element &&
          !popupRef.current?.contains(target) &&
          target.closest('[data-slot="sidebar-wrapper"]') === null
        ) {
          return eventDetails.cancel();
        }
        // The first Esc leaves the field, and its blur keeps what was typed.
        if (eventDetails.reason === "escape-key" && isEditableFocused()) {
          const field = document.activeElement;
          if (popupRef.current?.contains(field)) popupRef.current.focus({ preventScroll: true });
          else if (field instanceof HTMLElement) field.blur();
          return eventDetails.cancel();
        }
        // Closing unmounts a focused field without a blur, so commit-on-blur rows would
        // drop what was typed. Blur first so they commit.
        blurFocusedWithin(popupRef.current);
        closeReasonRef.current = eventDetails.reason;
        setOpen(false);
      }}
      onOpenChangeComplete={(nextOpen) => {
        if (!nextOpen) void closeAppModal();
      }}
    >
      <WorkWindow
        windowId={windowId}
        windowRef={popupRef}
        area={area}
        initialWidth={1080}
        initialHeight={760}
        finalFocus={(closeType) => {
          const keyboardClose =
            closeType === "keyboard" || closeReasonRef.current === "imperative-action";
          if (!keyboardClose) return false;
          if (!opener?.isConnected || opener === document.body) {
            // Dismissing a popup on open can remove its focused control.
            requestWorkspaceContentFocus();
            return false;
          }
          return opener;
        }}
        aria-label={label}
        data-app-modal=""
      >
        {children}
        <GlobalVoiceInputIndicator />
      </WorkWindow>
    </DialogPrimitive.Root>
  );
}

function blurFocusedWithin(container: HTMLElement | null) {
  const focused = document.activeElement;
  if (focused instanceof HTMLElement && container?.contains(focused)) focused.blur();
}

export function AppRouteModalClose() {
  const gt = useGT();
  return (
    <SharedTooltipTrigger
      render={
        <DialogPrimitive.Close
          aria-label={gt`Close`}
          render={<Button size="icon-sm" variant="ghost" />}
        />
      }
      label={
        <>
          <T>Close (Esc)</T>
        </>
      }
      side="bottom"
    >
      <XIcon />
    </SharedTooltipTrigger>
  );
}
