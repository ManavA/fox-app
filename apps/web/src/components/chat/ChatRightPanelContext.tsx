import type { TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { PaneDirection } from "../../panes/paneTree";
import type { SplitPaneKind } from "../../workspace/SplitMenu";
import { createContext, use, type ReactNode } from "react";
import { useStore, type StoreApi } from "zustand";
import { useRightPanelStore } from "../../rightPanelStore";

type RightPanelState = ReturnType<typeof useRightPanelStore.getState>;
export type ChatRightPanelStore = StoreApi<RightPanelState>;

const classicPanels: ChatRightPanelStore = {
  getState: useRightPanelStore.getState,
  getInitialState: useRightPanelStore.getInitialState,
  setState: useRightPanelStore.setState,
  subscribe: useRightPanelStore.subscribe,
};

interface WorkspacePanel {
  readonly kind: SplitPaneKind | null;
  readonly mount: HTMLElement | null;
  readonly detailsInPanel: boolean;
  readonly paneTitleMount: HTMLElement | null;
  readonly paneActionsMount: HTMLElement | null;
  readonly detailsButtonMount: HTMLElement | null;
  readonly detailsMount: HTMLElement | null;
  readonly detailsExpanded: boolean;
  readonly toggleDetails: () => void;
  readonly changedFiles: number;
  readonly sheet: boolean;
  readonly visible: boolean;
  readonly reveal: () => boolean;
  readonly terminalId: string | undefined;
  /** Where a terminal tab keeps its terminal while the pane shows something else. */
  readonly mainTerminal: { readonly id: string; readonly mount: HTMLElement | null } | null;
  readonly rememberTerminal: (terminalId: string) => void;
  readonly focus: () => void;
  readonly balanceWorkspacePanes: () => boolean;
  readonly focusPaneDirection: (direction: PaneDirection) => boolean;
  readonly showAgentTerminal: (terminalId: string) => void;
  readonly showOutput: (thread: ScopedThreadRef, itemId: TurnItemId) => void;
}

interface PanelContext {
  readonly store: ChatRightPanelStore;
  readonly workspace: WorkspacePanel | null;
  readonly inTabs: boolean;
  readonly titleMount: HTMLElement | null | undefined;
}
const classicContext: PanelContext = {
  store: classicPanels,
  workspace: null,
  inTabs: false,
  titleMount: undefined,
};
const RightPanelContext = createContext(classicContext);

export function ClassicRightPanelProvider({ children }: { readonly children: ReactNode }) {
  return <RightPanelContext value={classicContext}>{children}</RightPanelContext>;
}

export function TabsRightPanelProvider({
  children,
  workspace,
  titleMount,
}: {
  readonly children: ReactNode;
  readonly workspace: WorkspacePanel | null;
  readonly titleMount: HTMLElement | null | undefined;
}) {
  return (
    <RightPanelContext value={{ store: classicPanels, workspace, inTabs: true, titleMount }}>
      {children}
    </RightPanelContext>
  );
}

export function useChatRightPanelStore(): ChatRightPanelStore {
  return use(RightPanelContext).store;
}

export function useChatRightPanelState<T>(selector: (state: RightPanelState) => T): T {
  return useStore(useChatRightPanelStore(), selector);
}

export function useWorkspaceRightPanel(): WorkspacePanel | null {
  return use(RightPanelContext).workspace;
}

/** Where the tabs' row takes the chat's controls: null while it shows none, undefined without such a row. */
export function useWorkspaceTitleMount(): HTMLElement | null | undefined {
  return use(RightPanelContext).titleMount;
}

export function useWorkspaceTabs(): boolean {
  return use(RightPanelContext).inTabs;
}

export function WorkspaceSideChatPanelProvider({ children }: { readonly children: ReactNode }) {
  const store = useChatRightPanelStore();
  return (
    <RightPanelContext value={{ store, workspace: null, inTabs: true, titleMount: undefined }}>
      {children}
    </RightPanelContext>
  );
}
