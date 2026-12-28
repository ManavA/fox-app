import type { TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { SplitPaneKind } from "../../workspace/SplitMenu";
import { createContext, use, useState, type ReactNode } from "react";
import { useStore, type StoreApi } from "zustand";
import { createWorkspaceRightPanelStore, useRightPanelStore } from "../../rightPanelStore";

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
  readonly terminalId: string | undefined;
  readonly rememberTerminal: (terminalId: string) => void;
  readonly focus: () => void;
  readonly showFiles: () => void;
  readonly showAgentTerminal: (terminalId: string) => void;
  readonly showOutput: (thread: ScopedThreadRef, itemId: TurnItemId) => void;
}

interface PanelContext {
  readonly store: ChatRightPanelStore;
  readonly workspace: WorkspacePanel | null;
  readonly titlebar: HTMLElement | null;
}
const classicContext: PanelContext = { store: classicPanels, workspace: null, titlebar: null };
const RightPanelContext = createContext(classicContext);

export function ClassicRightPanelProvider({ children }: { readonly children: ReactNode }) {
  return <RightPanelContext value={classicContext}>{children}</RightPanelContext>;
}

export function TabsRightPanelProvider({
  children,
  workspace,
  titlebar,
}: {
  readonly children: ReactNode;
  readonly workspace: WorkspacePanel | null;
  readonly titlebar: HTMLElement | null;
}) {
  const [store] = useState(createWorkspaceRightPanelStore);
  return (
    <RightPanelContext
      value={{ store: workspace === null ? classicPanels : store, workspace, titlebar }}
    >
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

export function useWorkspaceTitlebar(): HTMLElement | null {
  return use(RightPanelContext).titlebar;
}

export function WorkspaceSideChatPanelProvider({ children }: { readonly children: ReactNode }) {
  const store = useChatRightPanelStore();
  return (
    <RightPanelContext value={{ store, workspace: null, titlebar: null }}>
      {children}
    </RightPanelContext>
  );
}
