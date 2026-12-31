import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react";

import type { DraftId } from "../../composerDraftStore";
import { lazyPanel } from "../../lib/lazyPanel";
import { closeThreadOverlay, useThreadOverlay } from "../chat/ChatOverlayHosts";
import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";
import { pageChangesDialogAtom } from "./usePageChanges";

const PageChangesViewer = lazyPanel(() => import("./PageChangesViewer"));

export function PageChangesDialogHost({
  threadRef,
  composerDraftTarget,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly composerDraftTarget: ScopedThreadRef | DraftId;
}) {
  const gt = useGT();
  const shown = useThreadOverlay(pageChangesDialogAtom, scopedThreadKey(threadRef));
  return (
    <Dialog
      open={shown !== null}
      onOpenChange={(open) => {
        if (!open) closeThreadOverlay(pageChangesDialogAtom);
      }}
    >
      <DialogPopup
        className="h-[min(92dvh,72rem)] max-w-7xl overflow-hidden max-sm:h-full"
        closeButtonSize="icon-sm"
      >
        <div className="shrink-0 px-4 pt-3 pb-3 pe-12">
          <DialogTitle>{gt`Page changes`}</DialogTitle>
        </div>
        {shown === null ? null : (
          <PageChangesViewer
            threadRef={threadRef}
            runId={shown.runId}
            composerDraftTarget={composerDraftTarget}
          />
        )}
      </DialogPopup>
    </Dialog>
  );
}
