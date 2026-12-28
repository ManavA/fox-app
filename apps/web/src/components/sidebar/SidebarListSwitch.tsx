import { useGT } from "gt-react";
import { CircleDotIcon, FolderTreeIcon, ListIcon } from "lucide-react";

import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";
import { SidebarHeaderIconButton } from "./SidebarThreadHeader";

/** Goes between the list of agents by state and the person's own list: folders or one plain list. */
export function SidebarListSwitch() {
  const gt = useGT();
  const agentsByState = useClientSettings((settings) => settings.sidebarAgentsByState);
  const folders = useClientSettings((settings) => settings.boringSidebarEnabled);
  const label = !agentsByState
    ? gt`List agents by state`
    : folders
      ? gt`Show project folders`
      : gt`Show the plain thread list`;
  const Icon = !agentsByState ? CircleDotIcon : folders ? FolderTreeIcon : ListIcon;
  return (
    <SidebarHeaderIconButton
      label={label}
      onClick={() => void updateClientSettings({ sidebarAgentsByState: !agentsByState })}
    >
      <Icon className="size-4" />
    </SidebarHeaderIconButton>
  );
}
