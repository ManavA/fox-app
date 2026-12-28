import { useMessages, msg, T } from "gt-react";
import {
  Columns2Icon,
  FileTextIcon,
  FolderIcon,
  GitCompareIcon,
  GlobeIcon,
  ListChecksIcon,
  TerminalIcon,
  SquareTerminalIcon,
} from "lucide-react";
import type { Ref } from "react";
import type { RightPanelSurface } from "../rightPanelStore";
import { Button } from "../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../components/ui/menu";
import type { WorkspacePaneKind } from "./workspaceLayout";

export type SplitPaneKind = Exclude<WorkspacePaneKind, "chat">;

export const WORKSPACE_SPLIT_PANES = {
  terminal: { label: msg("Terminal"), icon: TerminalIcon, surface: "terminal" },
  changes: { label: msg("Changes"), icon: GitCompareIcon, surface: "diff" },
  files: { label: msg("Files"), icon: FolderIcon, surface: "files" },
  preview: { label: msg("Preview"), icon: GlobeIcon, surface: "preview" },
  ready: { label: msg("Ready check"), icon: ListChecksIcon, surface: "fox" },
  output: { label: msg("Live output"), icon: SquareTerminalIcon, surface: null },
  plan: { label: msg("Plan and tasks"), icon: FileTextIcon, surface: null },
} as const;

export function workspacePaneShowsSurface(
  pane: SplitPaneKind,
  surface: RightPanelSurface | null | undefined,
): boolean {
  return (
    surface != null &&
    (surface.kind === WORKSPACE_SPLIT_PANES[pane].surface ||
      (pane === "files" && surface.kind === "file"))
  );
}

export function SplitMenu({
  available,
  onSelect,
  triggerRef,
}: {
  readonly triggerRef: Ref<HTMLButtonElement>;
  readonly available: readonly SplitPaneKind[];
  readonly onSelect: (kind: SplitPaneKind) => void;
}) {
  const m = useMessages();
  return (
    <Menu>
      <MenuTrigger
        ref={triggerRef}
        render={<Button type="button" variant="outline" size="sm-touch" />}
      >
        <Columns2Icon />
        <T>Split</T>
      </MenuTrigger>
      <MenuPopup align="end">
        {available.map((kind) => {
          const { label, icon: Icon } = WORKSPACE_SPLIT_PANES[kind];
          return (
            <MenuItem key={kind} onClick={() => onSelect(kind)}>
              <Icon />
              {m(label)}
            </MenuItem>
          );
        })}
      </MenuPopup>
    </Menu>
  );
}
