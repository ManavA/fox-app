import { runAfterCommandPalette } from "../commandPaletteStore";
import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  searchPaletteTerminals,
  terminalSearchDescription,
  terminalSearchSubject,
} from "@t3tools/client-runtime/state/terminal-search";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { AnyRouter } from "@tanstack/react-router";
import * as Atom from "effect/reactivity/Atom";
import { useGT, useMessages } from "gt-react";
import { SquareTerminalIcon } from "lucide-react";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { openAttentionTerminal } from "../lib/openAttention";
import { terminalAttentionKey, paletteTerminalsAtom } from "../state/attention";
import { closingTerminalIds } from "./terminal/closingTerminals";
import {
  ITEM_ICON_CLASS,
  type CommandPaletteActionItem,
  type CommandPaletteGroup,
} from "./CommandPalette.logic";
import type { WorkspaceLayout } from "../workspace/workspaceLayout";
import { workspaceLayoutStore } from "../workspaceLayoutStore";
import { toastManager } from "./ui/toast";

const noTerminals = Atom.make<Atom.Type<typeof paletteTerminalsAtom>>({
  terminals: [],
  showEnvironment: false,
});

export function useCommandPaletteTerminalResults(
  router: AnyRouter,
  query: string,
  environmentLabels: ReadonlyMap<EnvironmentId, string>,
  layout: WorkspaceLayout,
  current: string | undefined,
): { readonly group: CommandPaletteGroup | null; readonly items: CommandPaletteActionItem[] } {
  const gt = useGT();
  const m = useMessages();
  const { terminals, showEnvironment } = useAtomValue(
    query.trim() ? paletteTerminalsAtom : noTerminals,
  );
  const closed = new Set(
    [layout.closedTab, ...(layout.closedTabs ?? [])].flatMap((entry) =>
      entry?.tab.terminalTabId
        ? [terminalAttentionKey(entry.tab.thread, entry.tab.terminalTabId)]
        : [],
    ),
  );
  const candidates = terminals.flatMap((entry) => {
    const { terminal, ref } = entry;
    const value = terminalAttentionKey(ref, terminal.terminalId);
    if (closed.has(value)) return [];
    return [
      {
        ...entry,
        ...terminalSearchSubject(terminal, entry.project, current === value, m, entry.chatTitle),
        value,
      },
    ];
  });
  const items = new Map(
    candidates.map((entry) => {
      const { ref, terminal, value, projectId, title } = entry;
      const item: CommandPaletteActionItem = {
        kind: "action",
        value: `terminal:${value}`,
        title,
        description: terminalSearchDescription(
          entry,
          showEnvironment
            ? (environmentLabels.get(ref.environmentId) ?? ref.environmentId)
            : undefined,
          m,
        ),
        searchTerms: [],
        icon: <SquareTerminalIcon className={ITEM_ICON_CLASS} />,
        run: () =>
          openPaletteTerminal(router, ref, terminal.terminalId, projectId, () => {
            toastManager.add({ type: "info", title: gt`The terminal has ended.` });
          }),
      };
      return [value, item] as const;
    }),
  );
  const ranked = searchPaletteTerminals(candidates, query);
  return {
    items: [...items.values()],
    group:
      ranked.length === 0
        ? null
        : {
            value: "terminals",
            label: gt`Terminals`,
            items: ranked.flatMap(({ value }) => items.get(value) ?? []),
          },
  };
}

function openPaletteTerminal(
  router: AnyRouter,
  ref: ScopedThreadRef,
  terminalId: string,
  projectId: ProjectId | undefined,
  onEnded: () => void,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const unmount = appAtomRegistry.mount(paletteTerminalsAtom);
    const open = async () => {
      try {
        const key = terminalAttentionKey(ref, terminalId);
        const available = () =>
          !closingTerminalIds(ref).includes(terminalId) &&
          !isTabClosed(scopedThreadKey(ref), terminalId) &&
          appAtomRegistry
            .get(paletteTerminalsAtom)
            .terminals.some(
              (entry) => terminalAttentionKey(entry.ref, entry.terminal.terminalId) === key,
            );
        if (!(await openAttentionTerminal(router, ref, terminalId, projectId, available))) {
          onEnded();
        }
      } finally {
        unmount();
      }
    };
    runAfterCommandPalette(() => void open().then(resolve, reject));
  });
}

function isTabClosed(tabId: string, terminalId: string): boolean {
  const { closedTab, closedTabs } = workspaceLayoutStore.getState().layout;
  return [closedTab, ...(closedTabs ?? [])].some(
    (entry) => entry?.tab.id === tabId && entry.tab.terminalTabId === terminalId,
  );
}
