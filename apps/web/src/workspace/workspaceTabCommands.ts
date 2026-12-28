import type { WorkspaceTabCommand } from "@t3tools/contracts/keybindings";
import { msg } from "gt-react";

export const workspaceTabCommandLabels = {
  "workspace.renameTab": msg("Rename tab"),
  "workspace.markTabUnread": msg("Mark as unread"),
  "workspace.muteTab": msg("Mute tab"),
  "workspace.closeTab": msg("Close tab"),
  "workspace.closeOtherTabs": msg("Close other tabs"),
  "workspace.closeUnusedTabs": msg("Close unused tabs"),
} satisfies Record<WorkspaceTabCommand, string>;

export const workspaceTabMenuLabels = {
  ...workspaceTabCommandLabels,
  "workspace.renameTab": msg("Rename"),
  "workspace.muteTab": msg("Mute"),
  "workspace.closeTab": msg("Close"),
  "workspace.closeOtherTabs": msg("Close others"),
};
