import {
  decodePaneTree,
  paneIds,
  paneRow,
  reconcilePanes,
  type PaneLayout,
  type PaneNode,
  type SplitDirection,
} from "../../panes/paneTree";

/** Where a drawer group or a panel tab keeps its terminals. */
export interface TerminalPanes {
  /** In tree order. */
  terminalIds: string[];
  /** Left out for a single pane. */
  layout?: PaneNode;
  zoomed?: true;
  /** From before splits could nest: every pane in one line. Read, never written. */
  splitDirection?: SplitDirection;
}

/** Reads any stored form, also older or damaged ones. `terminalIds` decides which panes exist. */
export function terminalPaneLayout(stored: TerminalPanes): PaneLayout {
  const { terminalIds } = stored;
  const saved = decodePaneTree(stored.layout);
  return {
    root:
      saved === null
        ? paneRow(terminalIds, stored.splitDirection ?? "horizontal")
        : reconcilePanes(saved, terminalIds),
    zoomed: stored.zoomed === true && terminalIds.length > 1,
  };
}

export function withTerminalPaneLayout<T extends TerminalPanes>(stored: T, layout: PaneLayout): T {
  const { layout: _layout, zoomed: _zoomed, splitDirection: _splitDirection, ...rest } = stored;
  const terminalIds = paneIds(layout.root);
  const isSplit = terminalIds.length > 1;
  return {
    ...rest,
    terminalIds,
    ...(isSplit ? { layout: layout.root } : {}),
    ...(isSplit && layout.zoomed ? { zoomed: true as const } : {}),
  } as T;
}
