import { useMessages, msg, T } from "gt-react";
import {
  Columns2Icon,
  FileTextIcon,
  FolderIcon,
  GitCompareIcon,
  GlobeIcon,
  ListChecksIcon,
  PanelRightIcon,
  TerminalIcon,
  SquareTerminalIcon,
} from "lucide-react";
import type { ReactNode, Ref } from "react";
import { Button } from "../components/ui/button";
import {
  Menu,
  MenuCheckboxItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../components/ui/menu";
import type { WorkspacePaneKind } from "./workspaceLayout";

export { workspacePaneShowsSurface } from "./workspaceLayout";

export type SplitPaneKind = Exclude<WorkspacePaneKind, "chat">;

export const WORKSPACE_SPLIT_PANES = {
  terminal: { label: msg("Terminal"), icon: TerminalIcon, surface: "terminal" },
  changes: { label: msg("Changes"), icon: GitCompareIcon, surface: "diff" },
  files: { label: msg("Files"), icon: FolderIcon, surface: "files" },
  preview: { label: msg("Preview"), icon: GlobeIcon, surface: "preview" },
  ready: { label: msg("Ready check"), icon: ListChecksIcon, surface: "fox" },
  panel: { label: msg("Panel"), icon: PanelRightIcon, surface: null },
  output: { label: msg("Live output"), icon: SquareTerminalIcon, surface: null },
  plan: { label: msg("Plan and tasks"), icon: FileTextIcon, surface: null },
} as const;

export function WorkspacePaneShortcut({
  kind,
  label,
  pressed,
  onClick,
}: {
  readonly kind: SplitPaneKind;
  readonly label: string;
  readonly pressed: boolean;
  readonly onClick: () => void;
}) {
  const Icon = WORKSPACE_SPLIT_PANES[kind].icon;
  return (
    <Button
      type="button"
      variant="ghost-muted"
      size="xs"
      aria-pressed={pressed}
      data-tour={`pane-${kind}`}
      onClick={onClick}
      className="max-w-28"
    >
      <Icon aria-hidden className="sm:hidden" />
      <span className="truncate max-sm:sr-only">{label}</span>
    </Button>
  );
}

export function SplitMenu({
  available,
  isOpen,
  onSelect,
  triggerRef,
  terminalActions,
}: {
  readonly triggerRef: Ref<HTMLButtonElement>;
  readonly available: readonly SplitPaneKind[];
  readonly isOpen: (kind: SplitPaneKind) => boolean;
  readonly onSelect: (kind: SplitPaneKind) => void;
  readonly terminalActions?: ReactNode;
}) {
  const m = useMessages();
  return (
    <Menu>
      <MenuTrigger
        ref={triggerRef}
        render={<Button type="button" data-tour="split" variant="ghost-muted" size="xs" />}
      >
        <Columns2Icon />
        <span className="max-sm:sr-only">
          <T>Split</T>
        </span>
      </MenuTrigger>
      <MenuPopup align="end">
        {available.map((kind) => {
          const { label, icon: Icon } = WORKSPACE_SPLIT_PANES[kind];
          return (
            <MenuCheckboxItem
              key={kind}
              checked={isOpen(kind)}
              onCheckedChange={() => onSelect(kind)}
              indicatorPlacement="end"
              closeOnClick
            >
              <span className="flex items-center gap-2">
                <Icon />
                {m(label)}
              </span>
            </MenuCheckboxItem>
          );
        })}
        {terminalActions && available.length > 0 ? <MenuSeparator /> : null}
        {terminalActions}
      </MenuPopup>
    </Menu>
  );
}
