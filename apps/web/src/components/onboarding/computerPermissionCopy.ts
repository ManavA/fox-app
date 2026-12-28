import type { ComputerPermissionId } from "@t3tools/contracts/computerControl";
import { msg } from "gt-react";

interface PermissionCopy {
  readonly title: string;
  readonly purpose: string;
  readonly instruction: string;
  readonly action: string;
}

/** From macOS 27.3 an app gets full control through an override that the person adds by hand. */
export const usesOverridePage = (systemVersion = "0") => {
  const [major = 0, minor = 0] = systemVersion.split(".").map(Number);
  return major > 27 || (major === 27 && minor >= 3);
};

/** Apple's own page names, which the person has to find in System Settings. */
function macPermission(id: ComputerPermissionId, systemVersion = "0"): PermissionCopy {
  const major = Number(systemVersion.split(".")[0]);
  if (id === "screen_recording") {
    return {
      title: major < 15 ? msg("Screen Recording") : msg("Screen & System Audio Recording"),
      purpose: msg("This lets agents take pictures of windows."),
      instruction: msg("Fox shows a small card. Drag the Fox icon from it into the list."),
      action: msg("Allow screen recording"),
    };
  }
  const control = {
    purpose: msg("This lets agents read windows, click and type."),
    action: msg("Allow screen control"),
  };
  if (usesOverridePage(systemVersion)) {
    return {
      ...control,
      title: msg("System & App Protection Override"),
      instruction: msg(
        "Fox shows a small card that leads you. At the end press Override System Protections, not Choose Apps.",
      ),
    };
  }
  return {
    ...control,
    title: major < 27 ? msg("Accessibility") : msg("Device Control and Data Access"),
    instruction: msg("Fox shows a small card. Drag the Fox icon from it into the list."),
  };
}

const LINUX_PERMISSIONS: Record<ComputerPermissionId, PermissionCopy> = {
  accessibility: {
    title: msg("Read apps"),
    purpose: msg("This lets agents read windows and press buttons."),
    instruction: msg("Restart apps that were already open."),
    action: msg("Turn on app reading"),
  },
  screen_recording: {
    title: msg("Take pictures of windows"),
    purpose: msg("This lets agents take pictures of windows."),
    instruction: msg("Fox installs a small helper that your desktop allows to capture windows."),
    action: msg("Install capture helper"),
  },
  input: {
    title: msg("Use the pointer and keyboard"),
    purpose: msg("This lets agents click and type."),
    instruction: msg("Your desktop asks you to allow remote control. It remembers your answer."),
    action: msg("Ask for permission"),
  },
};

export const computerPermissionCopy = (
  platform: string,
  id: ComputerPermissionId,
  systemVersion?: string,
) => (platform === "darwin" ? macPermission(id, systemVersion) : LINUX_PERMISSIONS[id]);

/** What does not work without it. */
export const WITHOUT_PERMISSION: Record<ComputerPermissionId, string> = {
  accessibility: msg("If you skip this, agents cannot read windows, click or type."),
  screen_recording: msg(
    "If you skip this, agents cannot see pictures and drawn content, only text and buttons.",
  ),
  input: msg("If you skip this, agents can press buttons but not use the pointer or keyboard."),
};
