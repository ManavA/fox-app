import { balancePanes, layoutPanes, paneIds, removePane, type PaneNode } from "../panes/paneTree";
import type { WorkspacePaneKind, WorkspaceTab } from "./workspaceLayout";

const MIN_CHAT_WIDTH = 420;
const MIN_WORKSPACE_PANEL_WIDTH = 320;

const DEFAULT_WIDTH = {
  chat: 480,
  terminal: 480,
  changes: 480,
  files: 360,
  preview: 520,
  ready: 360,
  panel: 380,
  output: 420,
  plan: 360,
} satisfies Record<WorkspacePaneKind, number>;

export function workspaceSidePane(tab: WorkspaceTab): string | undefined {
  return tab.panes.beside ? "beside" : paneIds(tab.root).find((id) => id !== "chat");
}

/** Finds the split that separates two panes, even if the display tree pruned other branches. */
export function workspaceSplitPath(root: PaneNode, first: string, second: string): string {
  if (typeof root === "string") return "";
  const firstSide = paneIds(root.first);
  const hasFirst = firstSide.includes(first);
  const hasSecond = firstSide.includes(second);
  if (hasFirst !== hasSecond) return "";
  return hasFirst
    ? `0${workspaceSplitPath(root.first, first, second)}`
    : `1${workspaceSplitPath(root.second, first, second)}`;
}

export function workspacePaneSplit(root: PaneNode, path: string): PaneNode {
  for (const side of path) {
    if (typeof root === "string") break;
    root = side === "0" ? root.first : root.second;
  }
  return root;
}

export function minimumWorkspacePaneWidth(root: PaneNode): number {
  if (typeof root === "string") return root === "chat" ? MIN_CHAT_WIDTH : MIN_WORKSPACE_PANEL_WIDTH;
  const first = minimumWorkspacePaneWidth(root.first);
  const second = minimumWorkspacePaneWidth(root.second);
  return root.direction === "horizontal" ? first + second : Math.max(first, second);
}

export function workspaceDisplayTree(
  tab: WorkspaceTab,
  width: number,
  panelKind?: WorkspacePaneKind | null,
): PaneNode {
  const side = workspaceSidePane(tab);
  if (!side) return tab.root;
  // This tab is the terminal, not a chat with a pane beside it, so it needs no room for the chat.
  if (tab.terminalTabId !== undefined && tab.zoomed && tab.focusedPane === side) return tab.root;
  if (width < MIN_CHAT_WIDTH + MIN_WORKSPACE_PANEL_WIDTH) return "chat";
  const storedKind = tab.panes[side]!.kind;
  const kind = storedKind === "panel" ? (panelKind ?? storedKind) : storedKind;
  const oldRatio =
    tab.paneRatios?.[kind] ?? (storedKind === "panel" ? tab.paneRatios?.panel : undefined);
  // Old layouts saved a fraction without window geometry. Use a stable reference width.
  const storedWidth =
    tab.paneWidths?.[kind] ?? (oldRatio === undefined ? undefined : (1 - oldRatio) * 1200);
  let root = tab.root;
  while (typeof root !== "string" && minimumWorkspacePaneWidth(root) > width) {
    const ids = paneIds(root);
    const toHide = ids.includes(side) ? side : ids.findLast((id) => id !== "chat");
    if (!toHide) break;
    root = removePane(root, toHide) ?? "chat";
  }

  const panelSplit = paneIds(root).includes(side) ? workspaceSplitPath(root, "chat", side) : null;
  const fit = (node: PaneNode, available: number, path: string): PaneNode => {
    if (typeof node === "string") return node;
    if (node.direction === "vertical") {
      return {
        ...node,
        first: fit(node.first, available, `${path}0`),
        second: fit(node.second, available, `${path}1`),
      };
    }
    const desiredWidth =
      path === panelSplit
        ? available - (storedWidth ?? Math.min(DEFAULT_WIDTH[kind], available / 2))
        : available * node.ratio;
    const firstWidth = Math.max(
      minimumWorkspacePaneWidth(node.first),
      Math.min(available - minimumWorkspacePaneWidth(node.second), desiredWidth),
    );
    return {
      ...node,
      ratio: firstWidth / available,
      first: fit(node.first, firstWidth, `${path}0`),
      second: fit(node.second, available - firstWidth, `${path}1`),
    };
  };
  return fit(root, width, "");
}

export function balanceWorkspacePanes(
  tab: WorkspaceTab,
  width: number,
  panelKind?: WorkspacePaneKind | null,
): WorkspaceTab {
  const side = workspaceSidePane(tab);
  const storedKind = side ? tab.panes[side]?.kind : undefined;
  const kind = storedKind === "panel" ? (panelKind ?? storedKind) : storedKind;
  const root = balancePanes(tab.root);
  const paneWidths = { ...tab.paneWidths };
  const paneRatios = { ...tab.paneRatios };
  if (kind) {
    delete paneWidths[kind];
    delete paneRatios[kind];
  }
  if (storedKind) delete paneRatios[storedKind];
  if (side && kind) {
    const path = workspaceSplitPath(root, "chat", side);
    const available =
      layoutPanes(root).dividers.find((divider) => divider.path === path)!.area.width * width;
    const split = workspacePaneSplit(root, path);
    if (typeof split !== "string" && split.direction === "horizontal") {
      paneWidths[kind] = Math.round(available * (1 - split.ratio));
    }
  }
  return { ...tab, root, paneWidths, paneRatios, zoomed: false };
}
