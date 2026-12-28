import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { createPortal } from "react-dom";
import { previewRuntimeTabId } from "../../browser/previewRuntimeTabId";
import { usePreviewPanelInlineSize } from "../../hooks/usePreviewPanelInlineSize";
import { useThreadPreviewState } from "../../previewStateStore";
import { PortalContainerContext, usePortalContainer } from "../ui/portal-container";
import { RightPanelSheet } from "../RightPanelSheet";
import { RightPanelTabs, type RightPanelTabsProps } from "../RightPanelTabs";

type ChatRightPanelProps = Omit<
  RightPanelTabsProps,
  | "mode"
  | "inlineSize"
  | "maximized"
  | "previewSessions"
  | "desktopByTabId"
  | "previewRuntimeTabId"
  | "widthStorageKey"
> & {
  readonly threadRef: ScopedThreadRef;
  readonly mount?: HTMLElement | null | undefined;
  readonly mountPopupsInPanel?: boolean;
  readonly onFocusPane?: (() => void) | undefined;
  readonly sheet: boolean;
  readonly maximized: boolean;
  readonly workspaceLayoutElement: HTMLElement | null;
  readonly widthStorageKey: string | undefined;
  readonly sheetAnimationDurationMs: number;
  readonly onCloseSheet: () => void;
};

/**
 * The right panel, inline beside the chat column or as a sheet on narrow
 * layouts. Resize drag width and browser preview session state live here rather
 * than in ChatView so frequent updates stay localized to the panel.
 */
export function ChatRightPanel(props: ChatRightPanelProps) {
  const {
    threadRef,
    mount,
    mountPopupsInPanel,
    onFocusPane,
    sheet,
    workspaceLayoutElement,
    widthStorageKey,
    sheetAnimationDurationMs,
    onCloseSheet,
    maximized,
    layoutControls,
    ...tabs
  } = props;
  const inlineSize = usePreviewPanelInlineSize({
    container: workspaceLayoutElement,
    widthStorageKey,
  });
  const previewState = useThreadPreviewState(threadRef);
  const portalContainer = usePortalContainer();
  const resolvePreviewRuntimeTabId = (tabId: string) =>
    previewRuntimeTabId(threadRef, previewState.serverEpoch, tabId);
  if (mount) {
    return createPortal(
      <PortalContainerContext value={mountPopupsInPanel ? mount : portalContainer}>
        <div className="contents" onFocusCapture={onFocusPane} onPointerDownCapture={onFocusPane}>
          <RightPanelTabs
            attentionThread={threadRef}
            {...tabs}
            mode="embedded"
            previewSessions={previewState.sessions}
            desktopByTabId={previewState.desktopByTabId}
            previewRuntimeTabId={resolvePreviewRuntimeTabId}
          />
        </div>
      </PortalContainerContext>,
      mount,
    );
  }
  if (!sheet) {
    return (
      <RightPanelTabs
        {...tabs}
        attentionThread={threadRef}
        mode="inline"
        maximized={maximized}
        inlineSize={inlineSize}
        previewSessions={previewState.sessions}
        desktopByTabId={previewState.desktopByTabId}
        previewRuntimeTabId={resolvePreviewRuntimeTabId}
      />
    );
  }
  return (
    <RightPanelSheet
      animationDurationMs={sheetAnimationDurationMs}
      open={tabs.open === true}
      onClose={onCloseSheet}
    >
      <RightPanelTabs
        {...tabs}
        attentionThread={threadRef}
        mode="sheet"
        inlineSize={inlineSize}
        layoutControls={layoutControls}
        previewSessions={previewState.sessions}
        desktopByTabId={previewState.desktopByTabId}
        previewRuntimeTabId={resolvePreviewRuntimeTabId}
      />
    </RightPanelSheet>
  );
}
