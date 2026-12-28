import { useGT } from "gt-react";
import { CircleDotIcon, FolderTreeIcon, ListIcon } from "lucide-react";

import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";
import { SidebarHeaderIconButton } from "./SidebarThreadHeader";

/** Goes between the list of agents by state and the person's own list: folders or one plain list. */
export function SidebarListSwitch({
  workspace,
}: {
  readonly workspace?: { readonly agentsByState: boolean; readonly toggle: () => void };
}) {
  const gt = useGT();
  const storedAgentsByState = useClientSettings((settings) => settings.sidebarAgentsByState);
  const agentsByState = workspace?.agentsByState ?? storedAgentsByState;
  const folders = useClientSettings((settings) => settings.boringSidebarEnabled);
  const label = !agentsByState
    ? gt`List agents by state`
    : folders
      ? gt`Show project folders`
      : gt`Show the plain chat list`;
  const Icon = !agentsByState ? CircleDotIcon : folders ? FolderTreeIcon : ListIcon;
  return (
    <SidebarHeaderIconButton
      label={label}
      data-look-text-control=""
      onClick={
        workspace?.toggle ??
        (() => void updateClientSettings({ sidebarAgentsByState: !agentsByState }))
      }
    >
      <Icon className="size-4 app-terminal-look:hidden" />
      <span aria-hidden className="hidden app-terminal-look:inline">
        {agentsByState ? gt`Chats` : gt`Agents`}
      </span>
    </SidebarHeaderIconButton>
  );
}
